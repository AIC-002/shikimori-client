// Хук резолва для C31: все спецификаторы, кроме 'graphql', идут штатно.

/**
 * @param {string} specifier
 * @param {import('node:module').ResolveHookContext} context
 * @param {(specifier: string, context: import('node:module').ResolveHookContext) => Promise<{ url: string, format?: string, shortCircuit?: boolean }>} nextResolve
 * @returns {Promise<{ url: string, format?: string, shortCircuit?: boolean }>}
 */
export function resolve(specifier, context, nextResolve) {
  if (specifier === 'graphql') {
    return Promise.reject(new Error('graphql is not installed'));
  }
  return nextResolve(specifier, context);
}
