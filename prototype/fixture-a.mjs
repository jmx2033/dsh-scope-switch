export const name = 'fixture-a'
export function apply(ctx) {
  globalThis.__probeHost.apply(ctx, 'A')
}
