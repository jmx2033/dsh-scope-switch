export const name = 'fixture-b'
export function apply(ctx) {
  globalThis.__probeHost.apply(ctx, 'B')
}
