#!/usr/bin/env bash
set -euo pipefail

readonly REPO="rawr-ai/rawr-hq-template"
readonly WORKFLOW_PATH=".github/workflows/publish-habitat.yml"
readonly SLSA_PREDICATE="https://slsa.dev/provenance/v1"
readonly REGISTRY="https://registry.npmjs.org"
readonly BUN_PACKUMENT_ACCEPT="application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*"
# npm served the accepted SDK tarball 634s after upload. Allow 24 waits
# of 30 seconds per package. Stop scheduling retries 27 minutes into this publisher,
# including time spent reading, to leave room in the 35-minute job for the
# last verification (up to 180s of curl timeouts), setup and provenance.
readonly VERIFY_ATTEMPTS=25
readonly VERIFY_SLEEP=30
readonly VERIFY_RETRY_LIMIT=$((27 * 60))
SECONDS=0

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

sha512_hex() { openssl dgst -sha512 -r "$1" | awk '{print $1}'; }
sha512_sri() {
  local b64
  b64="$(openssl dgst -sha512 -binary "$1" | openssl base64 -A)" || return 1
  printf 'sha512-%s' "${b64}"
}

assert_no_long_lived_auth() {
  local auth_var
  for auth_var in \
    NODE_AUTH_TOKEN \
    NPM_TOKEN \
    NPM_CONFIG_TOKEN \
    npm_config_token \
    NPM_CONFIG__AUTHTOKEN \
    npm_config__authtoken \
    BUN_CONFIG_TOKEN
  do
    if [[ -n "${!auth_var:-}" ]]; then
      printf 'Refusing configured long-lived registry auth env var: %s\n' "${auth_var}" >&2
      return 1
    fi
  done
}

check_pkg_metadata() {
  local pkg_name="$1" version="$2" is_registry="$3" json_file="$4"
  jq -e \
    --arg name "${pkg_name}" \
    --arg ver "${version}" \
    --arg is_reg "${is_registry}" '
    .name == $name
    and .version == $ver
    and (.private != true)
    and (if $is_reg == "1" then true else (.private == false and .publishConfig.access == "public") end)
    and (if $name == "@habitat-ai/cli" then
          (.bin | type == "object" and (keys == ["habitat"]) and (.habitat == "./bin/run.js" or .habitat == "bin/run.js"))
          and (.dependencies["@habitat-ai/sdk"] == $ver)
        else
          (.bin == null)
        end)
  ' "${json_file}" >/dev/null
}

verify_handoff() {
  local handoff_dir="$1" expected_sha="$2" version="$3" expected_commit="$4"
  local step_dir tmp_pkg
  step_dir="$(mktemp -d "${WORK_DIR}/handoff.XXXXXX")" || return 1
  tmp_pkg="${step_dir}/package.json"

  [[ "${expected_commit}" =~ ^[0-9a-f]{40}$ ]] || { printf 'Invalid commit SHA: %s\n' "${expected_commit}" >&2; return 1; }
  [[ -d "${handoff_dir}" && ! -L "${handoff_dir}" ]] || { printf 'Handoff directory missing: %s\n' "${handoff_dir}" >&2; return 1; }

  local sdk_file="habitat-ai-sdk-${version}.tgz"
  local cli_file="habitat-ai-cli-${version}.tgz"
  local expected_list actual_list
  expected_list="$(printf '%s\n%s\nrelease-manifest.json\n' "${cli_file}" "${sdk_file}" | LC_ALL=C sort)" || return 1
  actual_list="$(ls -A1 "${handoff_dir}" | LC_ALL=C sort)" || return 1
  if [[ "${actual_list}" != "${expected_list}" ]]; then
    printf 'Handoff directory must contain exact closed 3-file set.\n' >&2
    return 1
  fi

  local f
  for f in "${sdk_file}" "${cli_file}" "release-manifest.json"; do
    [[ -f "${handoff_dir}/${f}" && ! -L "${handoff_dir}/${f}" ]] || {
      printf 'Handoff entry must be a regular file: %s\n' "${f}" >&2
      return 1
    }
  done

  local manifest="${handoff_dir}/release-manifest.json"
  local actual_manifest_sha
  actual_manifest_sha="$(sha512_hex "${manifest}")" || return 1
  if [[ -n "${expected_sha}" && "${actual_manifest_sha}" != "${expected_sha}" ]]; then
    printf 'Manifest SHA-512 mismatch: expected %s, got %s\n' "${expected_sha}" "${actual_manifest_sha}" >&2
    return 1
  fi

  if ! jq -e \
    --arg commit "${expected_commit}" \
    --arg ver "${version}" \
    --arg sdk_file "${sdk_file}" \
    --arg cli_file "${cli_file}" '
    .schemaVersion == 1
    and .commit == $commit
    and .version == $ver
    and (.packages | length == 2)
    and .packages[0].name == "@habitat-ai/sdk"
    and .packages[0].version == $ver
    and .packages[0].filename == $sdk_file
    and .packages[1].name == "@habitat-ai/cli"
    and .packages[1].version == $ver
    and .packages[1].filename == $cli_file
  ' "${manifest}" >/dev/null; then
    printf 'Release manifest identity or pair is invalid/stale.\n' >&2
    return 1
  fi

  local idx pkg_name file_name tgz_path exp_size exp_sri exp_hex act_size act_sri act_hex entries
  for idx in 0 1; do
    pkg_name="$(jq -r ".packages[${idx}].name" "${manifest}")" || return 1
    file_name="$(jq -r ".packages[${idx}].filename" "${manifest}")" || return 1
    exp_size="$(jq -r ".packages[${idx}].size" "${manifest}")" || return 1
    exp_sri="$(jq -r ".packages[${idx}].integrity" "${manifest}")" || return 1
    exp_hex="$(jq -r ".packages[${idx}].sha512Hex" "${manifest}")" || return 1
    tgz_path="${handoff_dir}/${file_name}"

    act_size="$(wc -c < "${tgz_path}" | tr -d ' ')" || return 1
    act_sri="$(sha512_sri "${tgz_path}")" || return 1
    act_hex="$(sha512_hex "${tgz_path}")" || return 1
    if [[ "${act_size}" != "${exp_size}" || "${act_sri}" != "${exp_sri}" || "${act_hex}" != "${exp_hex}" ]]; then
      printf 'Tarball bytes or SHA-512 integrity mismatch for %s.\n' "${pkg_name}" >&2
      return 1
    fi

    entries="$(tar -tzf "${tgz_path}")" || return 1
    if [[ -z "${entries}" ]] \
      || grep -vqE '^package(/|$)' <<< "${entries}" \
      || grep -qE '(^|/)\.\.(/|$)' <<< "${entries}"; then
      printf 'Disallowed archive entry path in %s.\n' "${tgz_path}" >&2
      return 1
    fi
    if [[ "$(grep -cx 'package/package.json' <<< "${entries}")" != "1" ]]; then
      printf 'Archive must contain exactly one package/package.json: %s\n' "${tgz_path}" >&2
      return 1
    fi
    if [[ "${pkg_name}" == "@habitat-ai/cli" ]] && ! grep -qx 'package/bin/run.js' <<< "${entries}"; then
      printf 'CLI archive missing package/bin/run.js.\n' >&2
      return 1
    fi
    if ! tar -xOzf "${tgz_path}" package/package.json > "${tmp_pkg}"; then
      printf 'Failed to extract package/package.json from %s.\n' "${tgz_path}" >&2
      return 1
    fi
    if ! check_pkg_metadata "${pkg_name}" "${version}" "0" "${tmp_pkg}"; then
      printf 'Archive package/package.json failed identity check for %s.\n' "${pkg_name}" >&2
      return 1
    fi
  done

  printf '%s\n' "${actual_manifest_sha}"
}

# Returns: 0 = verified match, 2 = retryable propagation gap, 1 = fatal mismatch/error.
# Every critical command checks its exit status explicitly because callers may inspect $? with ||.
verify_published_product() {
  local pkg_name="$1" version="$2" commit="$3" tgz_path="$4" exp_sri="$5" exp_hex="$6" allow_retry="$7"
  local unscoped="${pkg_name#@habitat-ai/}"
  local encoded="%40habitat-ai%2F${unscoped}"
  local packument_path="@habitat-ai%2f${unscoped}"
  local purl="pkg:npm/%40habitat-ai/${unscoped}@${version}"
  local ref="refs/tags/habitat-cli-v${version}"
  local step_dir
  step_dir="$(mktemp -d "${WORK_DIR}/verify.XXXXXX")" || return 1

  local ver_status tar_status att_status
  ver_status="$(curl -sS --max-time 30 -o "${step_dir}/ver.json" -w '%{http_code}' -H 'Accept: application/json' "${REGISTRY}/${encoded}/${version}")" || ver_status="000"
  if [[ "${ver_status}" == "000" || "${ver_status}" == "404" || "${ver_status}" == "429" || "${ver_status}" =~ ^5 ]]; then
    printf '%s@%s: version endpoint returned HTTP %s.\n' "${pkg_name}" "${version}" "${ver_status}" >&2
    [[ "${allow_retry}" == "1" ]] && return 2
    return 1
  fi
  if [[ "${ver_status}" != "200" ]]; then
    printf '%s@%s: unexpected version HTTP %s.\n' "${pkg_name}" "${version}" "${ver_status}" >&2
    return 1
  fi
  if ! check_pkg_metadata "${pkg_name}" "${version}" "1" "${step_dir}/ver.json"; then
    printf '%s@%s: registry version metadata/bin mismatch.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi

  local reg_sri tarball_url att_url
  reg_sri="$(jq -r '.dist.integrity // ""' "${step_dir}/ver.json")" || return 1
  tarball_url="$(jq -r '.dist.tarball // ""' "${step_dir}/ver.json")" || return 1
  att_url="$(jq -r '.dist.attestations.url // ""' "${step_dir}/ver.json")" || return 1
  if [[ "${reg_sri}" != "${exp_sri}" ]]; then
    printf '%s@%s: dist.integrity mismatch.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi
  if [[ "${tarball_url}" != "${REGISTRY}/"* ]]; then
    printf '%s@%s: unexpected dist.tarball origin %s.\n' "${pkg_name}" "${version}" "${tarball_url}" >&2
    return 1
  fi
  if [[ -z "${att_url}" ]]; then
    printf '%s@%s: missing dist.attestations.url.\n' "${pkg_name}" "${version}" >&2
    [[ "${allow_retry}" == "1" ]] && return 2
    return 1
  fi
  if [[ "${att_url}" != "${REGISTRY}/-/npm/v1/attestations/"* ]]; then
    printf '%s@%s: unexpected attestations URL %s.\n' "${pkg_name}" "${version}" "${att_url}" >&2
    return 1
  fi

  local pack_kind pack_accept pack_label pack_file pack_ver_file pack_status pack_sri pack_tarball_url
  for pack_kind in abbreviated full; do
    if [[ "${pack_kind}" == "abbreviated" ]]; then
      pack_accept="${BUN_PACKUMENT_ACCEPT}"
      pack_label="abbreviated packument"
    else
      pack_accept="application/json"
      pack_label="full packument"
    fi
    pack_file="${step_dir}/pack-${pack_kind}.json"
    pack_ver_file="${step_dir}/pack-${pack_kind}-ver.json"
    pack_status="$(curl -sS --max-time 30 -o "${pack_file}" -w '%{http_code}' -H "Accept: ${pack_accept}" "${REGISTRY}/${packument_path}")" || pack_status="000"
    if [[ "${pack_status}" == "000" || "${pack_status}" == "404" || "${pack_status}" == "429" || "${pack_status}" =~ ^5 ]]; then
      printf '%s@%s: %s returned HTTP %s.\n' "${pkg_name}" "${version}" "${pack_label}" "${pack_status}" >&2
      [[ "${allow_retry}" == "1" ]] && return 2
      return 1
    fi
    if [[ "${pack_status}" != "200" ]]; then
      printf '%s@%s: unexpected %s HTTP %s.\n' "${pkg_name}" "${version}" "${pack_label}" "${pack_status}" >&2
      return 1
    fi
    if ! jq -e --arg name "${pkg_name}" --arg ver "${version}" '.name == $name and (.versions | type == "object" and has($ver))' "${pack_file}" >/dev/null 2>&1; then
      printf '%s@%s: version absent from %s.\n' "${pkg_name}" "${version}" "${pack_label}" >&2
      [[ "${allow_retry}" == "1" ]] && return 2
      return 1
    fi
    if ! jq --arg ver "${version}" '.versions[$ver]' "${pack_file}" > "${pack_ver_file}"; then
      return 1
    fi
    if ! check_pkg_metadata "${pkg_name}" "${version}" "1" "${pack_ver_file}"; then
      printf '%s@%s: %s metadata/bin mismatch.\n' "${pkg_name}" "${version}" "${pack_label}" >&2
      return 1
    fi
    pack_sri="$(jq -r '.dist.integrity // ""' "${pack_ver_file}")" || return 1
    pack_tarball_url="$(jq -r '.dist.tarball // ""' "${pack_ver_file}")" || return 1
    if [[ "${pack_sri}" != "${exp_sri}" || "${pack_tarball_url}" != "${tarball_url}" ]]; then
      printf '%s@%s: %s dist.integrity or dist.tarball mismatch.\n' "${pkg_name}" "${version}" "${pack_label}" >&2
      return 1
    fi
  done

  tar_status="$(curl -sS --max-time 60 -o "${step_dir}/downloaded.tgz" -w '%{http_code}' "${tarball_url}")" || tar_status="000"
  if [[ "${tar_status}" == "000" || "${tar_status}" == "404" || "${tar_status}" == "429" || "${tar_status}" =~ ^5 ]]; then
    printf '%s@%s: tarball returned HTTP %s.\n' "${pkg_name}" "${version}" "${tar_status}" >&2
    [[ "${allow_retry}" == "1" ]] && return 2
    return 1
  fi
  if [[ "${tar_status}" != "200" ]]; then
    printf '%s@%s: unexpected tarball HTTP %s.\n' "${pkg_name}" "${version}" "${tar_status}" >&2
    return 1
  fi
  if ! cmp -s "${step_dir}/downloaded.tgz" "${tgz_path}"; then
    printf '%s@%s: served tarball bytes diverged from accepted archive.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi

  att_status="$(curl -sS --max-time 30 -o "${step_dir}/att.json" -w '%{http_code}' -H 'Accept: application/json' "${att_url}")" || att_status="000"
  if [[ "${att_status}" == "000" || "${att_status}" == "404" || "${att_status}" == "429" || "${att_status}" =~ ^5 ]]; then
    printf '%s@%s: attestations endpoint returned HTTP %s.\n' "${pkg_name}" "${version}" "${att_status}" >&2
    [[ "${allow_retry}" == "1" ]] && return 2
    return 1
  fi
  if [[ "${att_status}" != "200" ]]; then
    printf '%s@%s: unexpected attestations HTTP %s.\n' "${pkg_name}" "${version}" "${att_status}" >&2
    return 1
  fi

  if ! jq -e --arg pt "${SLSA_PREDICATE}" '(.attestations | type == "array") and ((.attestations | map(select(.predicateType == $pt)) | length) == 1)' "${step_dir}/att.json" >/dev/null 2>&1; then
    printf '%s@%s: expected exactly 1 SLSA v1 provenance bundle.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi
  if ! jq --arg pt "${SLSA_PREDICATE}" '.attestations | map(select(.predicateType == $pt))[0].bundle' "${step_dir}/att.json" > "${step_dir}/bundle.json"; then
    return 1
  fi

  if ! gh attestation verify "${step_dir}/downloaded.tgz" \
    --bundle "${step_dir}/bundle.json" \
    --digest-alg sha512 \
    --repo "${REPO}" \
    --signer-workflow "${REPO}/${WORKFLOW_PATH}" \
    --source-ref "${ref}" \
    --source-digest "${commit}" >/dev/null; then
    printf '%s@%s: gh attestation verify failed.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi

  local dsse_payload
  dsse_payload="$(jq -r '.dsseEnvelope.payload // ""' "${step_dir}/bundle.json")" || return 1
  if [[ -z "${dsse_payload}" ]]; then
    printf '%s@%s: verified bundle missing dsseEnvelope.payload.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi
  if ! printf '%s' "${dsse_payload}" | openssl base64 -d -A | jq -e \
    --arg pt "${SLSA_PREDICATE}" \
    --arg purl "${purl}" \
    --arg hex "${exp_hex}" '
    .predicateType == $pt
    and (.subject | length == 1)
    and .subject[0].name == $purl
    and .subject[0].digest.sha512 == $hex
  ' >/dev/null 2>&1; then
    printf '%s@%s: verified SLSA subject PURL/sha512 mismatch.\n' "${pkg_name}" "${version}" >&2
    return 1
  fi
  return 0
}

probe_pre_publish_state() {
  local pkg_name="$1" version="$2" commit="$3" tgz_path="$4" exp_sri="$5" exp_hex="$6"
  local unscoped="${pkg_name#@habitat-ai/}"
  local encoded="%40habitat-ai%2F${unscoped}"
  local packument_path="@habitat-ai%2f${unscoped}"
  local step_dir
  step_dir="$(mktemp -d "${WORK_DIR}/probe.XXXXXX")" || return 1

  local ver_status pack_kind pack_accept pack_label pack_file pack_status
  ver_status="$(curl -sS --max-time 30 -o "${step_dir}/ver.json" -w '%{http_code}' -H 'Accept: application/json' "${REGISTRY}/${encoded}/${version}")" || ver_status="000"
  if [[ "${ver_status}" == "404" ]]; then
    for pack_kind in full abbreviated; do
      if [[ "${pack_kind}" == "abbreviated" ]]; then
        pack_accept="${BUN_PACKUMENT_ACCEPT}"
        pack_label="abbreviated packument"
      else
        pack_accept="application/json"
        pack_label="full packument"
      fi
      pack_file="${step_dir}/pack-${pack_kind}.json"
      pack_status="$(curl -sS --max-time 30 -o "${pack_file}" -w '%{http_code}' -H "Accept: ${pack_accept}" "${REGISTRY}/${packument_path}")" || pack_status="000"
      if [[ "${pack_status}" == "200" ]] && jq -e --arg name "${pkg_name}" --arg ver "${version}" '.name == $name and (.versions | type == "object" and (has($ver) | not))' "${pack_file}" >/dev/null 2>&1; then
        continue
      fi
      if [[ "${pack_status}" == "404" ]] && jq -e '(.error | type == "string") and (.error | test("not found"; "i"))' "${pack_file}" >/dev/null 2>&1; then
        continue
      fi
      printf '%s@%s: ambiguous registry absence (%s HTTP %s).\n' "${pkg_name}" "${version}" "${pack_label}" "${pack_status}" >&2
      return 1
    done
    printf 'absent\n'
    return 0
  fi
  if [[ "${ver_status}" == "200" ]]; then
    if ! verify_published_product "${pkg_name}" "${version}" "${commit}" "${tgz_path}" "${exp_sri}" "${exp_hex}" "0"; then
      return 1
    fi
    printf 'reusable\n'
    return 0
  fi
  printf '%s@%s: refusing after HTTP %s registry probe.\n' "${pkg_name}" "${version}" "${ver_status}" >&2
  return 1
}

publish_one_tarball() {
  local tgz_path="$1" exp_hex="$2"
  local current_hex pub_cwd
  current_hex="$(sha512_hex "${tgz_path}")" || return 1
  if [[ "${current_hex}" != "${exp_hex}" ]]; then
    printf 'Tarball changed on disk before upload: %s\n' "${tgz_path}" >&2
    return 1
  fi
  pub_cwd="$(mktemp -d "${WORK_DIR}/publish.XXXXXX")" || return 1
  printf 'registry=%s/\nupdate-notifier=false\n' "${REGISTRY}" > "${pub_cwd}/.npmrc" || return 1
  (
    cd "${pub_cwd}"
    env -u NPM_CONFIG_REGISTRY -u npm_config_registry -u NPM_CONFIG_USERCONFIG -u npm_config_userconfig \
      -u NPM_CONFIG_GLOBALCONFIG -u npm_config_globalconfig -u NPM_CONFIG_PROVENANCE -u npm_config_provenance \
      -u NPM_CONFIG_ACCESS -u npm_config_access -u NPM_CONFIG_TAG -u npm_config_tag \
      NPM_CONFIG_USERCONFIG="${pub_cwd}/.npmrc" \
      NPM_CONFIG_GLOBALCONFIG=/dev/null \
      NPM_CONFIG_UPDATE_NOTIFIER=false \
      npm publish "${tgz_path}" \
        --provenance \
        --access public \
        --ignore-scripts \
        --registry="${REGISTRY}" \
        --no-update-notifier
  )
}

mode="${1:-}"
case "${mode}" in
  verify-handoff)
    handoff_dir="${2:?handoff dir required}"
    version="$(jq -r .version apps/habitat/package.json packages/core/sdk/package.json | sort -u)"
    [[ "${version}" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] || { printf 'Workspace SDK/CLI version mismatch.\n' >&2; exit 1; }
    if [[ "${GITHUB_EVENT_NAME:-}" == "push" && "${GITHUB_REF:-}" == refs/tags/habitat-cli-v* ]]; then
      [[ "${GITHUB_REF_NAME:-}" == "habitat-cli-v${version}" ]] || { printf 'Tag %s != habitat-cli-v%s\n' "${GITHUB_REF_NAME:-}" "${version}" >&2; exit 1; }
    fi
    manifest_sha="$(verify_handoff "${handoff_dir}" "" "${version}" "${GITHUB_SHA:?GITHUB_SHA required}")"
    if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
      printf 'manifest_sha512=%s\n' "${manifest_sha}" >> "${GITHUB_OUTPUT}"
    fi
    printf 'manifest_sha512=%s\n' "${manifest_sha}"
    ;;

  publish)
    handoff_dir="${2:?handoff dir required}"
    expected_manifest_sha="${3:?expected manifest sha512 required}"
    assert_no_long_lived_auth

    [[ "${GITHUB_REPOSITORY:-}" == "${REPO}" ]] || { printf 'Unexpected repository %s (expected %s).\n' "${GITHUB_REPOSITORY:-}" "${REPO}" >&2; exit 1; }
    version="${GITHUB_REF_NAME#habitat-cli-v}"
    [[ "${GITHUB_REF_NAME:-}" == "habitat-cli-v${version}" && "${GITHUB_REF:-}" == "refs/tags/habitat-cli-v${version}" ]] || {
      printf 'Tag/ref mismatch: %s / %s\n' "${GITHUB_REF_NAME:-}" "${GITHUB_REF:-}" >&2
      exit 1
    }
    ws_version="$(jq -r .version apps/habitat/package.json packages/core/sdk/package.json | sort -u)"
    [[ "${ws_version}" == "${version}" ]] || { printf 'Workspace version %s != tag version %s.\n' "${ws_version}" "${version}" >&2; exit 1; }

    verify_handoff "${handoff_dir}" "${expected_manifest_sha}" "${version}" "${GITHUB_SHA:?GITHUB_SHA required}" >/dev/null

    manifest="${handoff_dir}/release-manifest.json"
    sdk_tgz="${handoff_dir}/$(jq -r '.packages[0].filename' "${manifest}")"
    sdk_sri="$(jq -r '.packages[0].integrity' "${manifest}")"
    sdk_hex="$(jq -r '.packages[0].sha512Hex' "${manifest}")"
    cli_tgz="${handoff_dir}/$(jq -r '.packages[1].filename' "${manifest}")"
    cli_sri="$(jq -r '.packages[1].integrity' "${manifest}")"
    cli_hex="$(jq -r '.packages[1].sha512Hex' "${manifest}")"

    sdk_state="$(probe_pre_publish_state "@habitat-ai/sdk" "${version}" "${GITHUB_SHA}" "${sdk_tgz}" "${sdk_sri}" "${sdk_hex}")"
    cli_state="$(probe_pre_publish_state "@habitat-ai/cli" "${version}" "${GITHUB_SHA}" "${cli_tgz}" "${cli_sri}" "${cli_hex}")"
    if [[ "${sdk_state}" == "absent" && "${cli_state}" == "reusable" ]]; then
      printf 'Unsafe registry state: @habitat-ai/cli@%s exists while @habitat-ai/sdk is absent.\n' "${version}" >&2
      exit 1
    fi

    for idx in 0 1; do
      if [[ "${idx}" == "0" ]]; then
        pkg_name="@habitat-ai/sdk"; state="${sdk_state}"; tgz="${sdk_tgz}"; sri="${sdk_sri}"; hex="${sdk_hex}"
      else
        pkg_name="@habitat-ai/cli"; state="${cli_state}"; tgz="${cli_tgz}"; sri="${cli_sri}"; hex="${cli_hex}"
      fi
      if [[ "${state}" == "reusable" ]]; then
        printf '%s@%s: reused\n' "${pkg_name}" "${version}"
        continue
      fi
      publish_one_tarball "${tgz}" "${hex}"
      uploaded_at=$SECONDS
      verified=0
      for ((attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt++)); do
        rc=0
        verify_published_product "${pkg_name}" "${version}" "${GITHUB_SHA}" "${tgz}" "${sri}" "${hex}" "1" || rc=$?
        if [[ "${rc}" == "0" ]]; then
          verified=1
          break
        fi
        if [[ "${rc}" != "2" ]]; then
          exit "${rc}"
        fi
        printf '%ss after upload, attempt %s/%s.\n' "$((SECONDS - uploaded_at))" "${attempt}" "${VERIFY_ATTEMPTS}" >&2
        if ((attempt == VERIFY_ATTEMPTS || SECONDS + VERIFY_SLEEP >= VERIFY_RETRY_LIMIT)); then
          break
        fi
        sleep "${VERIFY_SLEEP}"
        if ((SECONDS >= VERIFY_RETRY_LIMIT)); then break; fi
      done
      [[ "${verified}" == "1" ]] || { printf 'Timed out verifying %s@%s.\n' "${pkg_name}" "${version}" >&2; exit 1; }
      printf '%s@%s: published\n' "${pkg_name}" "${version}"
    done
    ;;

  *)
    printf 'Usage: %s <verify-handoff <dir> | publish <dir> <expected-manifest-sha512>>\n' "$0" >&2
    exit 1
    ;;
esac
