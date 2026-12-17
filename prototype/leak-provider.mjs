export const name = 'leak-provider'
export function apply(ctx) {
  globalThis.__probeHost.applyLeaky(ctx, 'LEAK')
}
