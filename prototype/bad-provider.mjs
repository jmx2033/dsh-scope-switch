export const name = 'fixture-c-bad'
export function apply(ctx) {
  globalThis.__probeHost.applyBad(ctx, 'BAD')
}
