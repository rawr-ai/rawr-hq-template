export function render(schedule: string) {
  return JSON.stringify({ format: "dependency-sol-163d", draft: schedule });
}
