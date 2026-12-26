export type RpcUrlEnvironment = Readonly<Record<string, string | undefined>>;

/** Resolve only explicitly supported mainnet RPC families. Unknown networks never fall back to Ethereum. */
export function getRpcUrlForNetwork(
  network: string,
  env: RpcUrlEnvironment = process.env,
): string {
  const normalized = String(network || '').toUpperCase().trim();
  switch (normalized) {
    case 'ERC20':
    case 'ETH':
    case 'ETHEREUM':
      return env.ETH_RPC_URL || env.EVM_RPC_URL || 'https://cloudflare-eth.com';
    case 'BEP20':
    case 'BSC':
    case 'BINANCE':
      return env.BSC_RPC_URL || 'https://bsc-dataseed.binance.org';
    case 'TRC20':
    case 'TRON':
      return env.TRON_RPC_URL || 'https://api.trongrid.io';
    default:
      throw new Error('Unsupported network; refusing to select an RPC endpoint.');
  }
}
