/** The preset writes these exact bytes and binds them to the installed catalog. */
export const workspaceCheckCaller = `import { runWorkspaceCheck } from "@habitat-ai/cli/nx-check";

process.exitCode = await runWorkspaceCheck();
`;
