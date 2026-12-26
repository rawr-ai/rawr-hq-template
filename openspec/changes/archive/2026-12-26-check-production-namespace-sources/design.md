## Context

Removing a project declaration removes its rule applications. The pack still knows the production locations and the current inventory still contains the source. A second project registry would repeat those facts.

## Goals / Non-Goals

Catch unowned JavaScript and TypeScript modules at the pack's production locations in both full checks. Preserve repair and focused work. This check says nothing about the right to import a file, generated artifacts, native entry points or support outside those locations.

## Decisions

1. Reuse the request's live, Git-visible files. Test the source path even without package metadata, an Nx node or a module reference. Keep managed outputs outside discovery.
2. Match the pack's actual path segments. The most specific matching production location determines the kind. A more general package location cannot absorb an independent SDK. For one kind with multiple possible depths, a real selection at either valid anchor suffices. Never turn a service's source folder into another required project.
3. Keep the existing mount and selection diagnostics. A provider consumes its own independent slot. Direct family helpers remain with the resource. A missing parent or a wrong selection needs one repair.
4. Identify the unowned file and the expected kind. Explain the allowed roots and how to restore the declaration or move the source. Use the normal bounded placement report. Do not infer new applications.
5. When a service loses its selection, use a surviving `project.json` to group files needing the same repair. A family with a selected child cannot become a service itself, so report each missing sibling separately. Only a valid packaged selection can satisfy the check.

## Risks / Trade-offs

A clean layout cannot prevent a legitimate tool from being shipped by a different project. Entry and import checks remain independent. Outside these locations a command, a root project or a broad reviewed pattern cannot identify a file as tooling. That needs separate operation evidence.
