/**
 * Reject a stalled RPC operation. The caller must destroy its transport in a
 * finally block so timed-out sockets cannot survive the lease release.
 * @template T
 * @param {Promise<T>} operation
 * @param {number} timeoutMs
 * @returns {Promise<T>}
 */
export async function withProviderTimeout(operation, timeoutMs) {
  let timer;
  /** @type {Promise<T>} */
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('EVM provider request timed out')), timeoutMs);
  });
  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
