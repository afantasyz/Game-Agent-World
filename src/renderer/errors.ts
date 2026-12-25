export function message(error: unknown) {
  return String(error instanceof Error ? error.message : error)
    .split('Error: ')
    .at(-1)!
}
