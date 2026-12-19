// These are the two published Core 4 extension variants. Keep them independent of the generator.
export function core4Manifest(id: string, nodeTypes: "24.13.3" | "24.19.5"): string {
  return `{
  "name": "habitat-extension-${id}",
  "version": "0.1.0",
  "description": "A standalone native Oclif extension",
  "license": "UNLICENSED",
  "type": "module",
  "files": [
    "dist",
    "README.md"
  ],
  "engines": {
    "node": "^24.18.1"
  },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "node --test test/commands.test.mjs"
  },
  "dependencies": {
    "@oclif/core": "4.13.3"
  },
  "devDependencies": {
    "@types/node": "${nodeTypes}",
    "typescript": "5.9.3"
  },
  "oclif": {
    "commands": {
      "strategy": "explicit",
      "target": "./dist/commands.js",
      "identifier": "COMMANDS"
    }
  }
}
`;
}

export function core4Readme(id: string): string {
  return `# habitat-extension-${id}

A standalone Oclif extension with the \`${id}:hello\` command.

## Development

Use Node.js 24.18.1 or a later compatible Node.js 24 release.

\`\`\`sh
npm install
npm run build
npm test
\`\`\`

The native command accepts an optional name (default: \`world\`) and an
\`--uppercase\` / \`-u\` flag. Tests use Oclif discovery and parsing in real
Node.js child processes.

Oclif reads the explicit \`COMMANDS\` export from \`dist/commands.js\`. No
Habitat SDK, CLI, workspace-relative import, or Nx installation is needed to
build and test this package. No Nx project registration is generated.

Generation creates source only. It does not install, link, or activate this
extension in an Oclif host. Choose publication metadata and a license before
publishing the package.
`;
}
