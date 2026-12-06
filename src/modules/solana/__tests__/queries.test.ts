import {Connection, PublicKey} from '@solana/web3.js';
import {
  getBalance,
  getBalanceAtSlot,
  getMultipleBalances,
  getTokenAccounts,
  getTokenAccountsAtSlot,
  getAccountInfo,
} from '../queries';

describe('getBalance', () => {
  it('returns bigint (not number)', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    (connection.getBalance as jest.Mock).mockResolvedValueOnce(2_500_000_000);

    const owner = new PublicKey('So11111111111111111111111111111111111111112');
    const result = await getBalance(connection, owner);

    expect(typeof result).toBe('bigint');
    expect(result).toBe(2_500_000_000n);
  });

  it('calls RPC with correct pubkey', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    (connection.getBalance as jest.Mock).mockResolvedValueOnce(0);

    const owner = new PublicKey('So11111111111111111111111111111111111111112');
    await getBalance(connection, owner);

    expect(connection.getBalance).toHaveBeenCalledWith(owner);
  });
});

describe('getMultipleBalances', () => {
  it('returns lamports per pubkey (0n for null accounts)', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    (connection.getMultipleAccountsInfo as jest.Mock).mockResolvedValueOnce([
      {lamports: 17_000_000_000},
      null,
    ]);

    const keys = [
      new PublicKey('So11111111111111111111111111111111111111112'),
      new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
    ];
    const result = await getMultipleBalances(connection, keys);

    expect(result).toEqual([17_000_000_000n, 0n]);
    expect(connection.getMultipleAccountsInfo).toHaveBeenCalledWith(keys);
  });

  it('returns [] without an RPC call for empty input', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');

    const result = await getMultipleBalances(connection, []);

    expect(result).toEqual([]);
    expect(connection.getMultipleAccountsInfo).not.toHaveBeenCalled();
  });
});

describe('getTokenAccounts', () => {
  it('parses token account response correctly', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    const owner = new PublicKey('So11111111111111111111111111111111111111112');

    const mockAccount = {
      pubkey: new PublicKey('TokenAccountAddr111111111111111111111111111'),
      account: {
        data: {
          parsed: {
            info: {
              mint: 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW',
              owner: 'So11111111111111111111111111111111111111112',
              tokenAmount: {
                amount: '1000000000',
                decimals: 9,
                uiAmount: 1.0,
                uiAmountString: '1',
              },
            },
          },
        },
      },
    };

    (connection.getParsedTokenAccountsByOwner as jest.Mock).mockResolvedValueOnce({
      value: [mockAccount],
    });

    const result = await getTokenAccounts(connection, owner);

    expect(result).toHaveLength(1);
    expect(result[0].mint).toBe('B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW');
    expect(result[0].owner).toBe('So11111111111111111111111111111111111111112');
    expect(result[0].amount).toBe('1000000000');
    expect(result[0].decimals).toBe(9);
    expect(result[0].address).toBe('TokenAccountAddr111111111111111111111111111');
  });

  it('returns empty array for no accounts', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    const owner = new PublicKey('So11111111111111111111111111111111111111112');

    (connection.getParsedTokenAccountsByOwner as jest.Mock).mockResolvedValueOnce({
      value: [],
    });

    const result = await getTokenAccounts(connection, owner);

    expect(result).toEqual([]);
  });
});

describe('getAccountInfo', () => {
  it('returns executable=true when the account is a program', async () => {
    const connection = {
      getAccountInfo: jest.fn(async () => ({executable: true})),
    } as never;
    const res = await getAccountInfo(connection, {toBase58: () => 'P'} as never);
    expect(res).toEqual({exists: true, executable: true});
  });

  it('returns exists=false when the account is missing', async () => {
    const connection = {getAccountInfo: jest.fn(async () => null)} as never;
    const res = await getAccountInfo(connection, {toBase58: () => 'X'} as never);
    expect(res).toEqual({exists: false, executable: false});
  });
});

// presale SOL refresh (2026-12-06): reads that report the slot they were answered at
describe('reads at a slot', () => {
  const owner = new PublicKey('So11111111111111111111111111111111111111112');

  it('getBalanceAtSlot returns the lamports and the context slot', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    (connection.getBalanceAndContext as jest.Mock).mockResolvedValueOnce({context: {slot: 4242}, value: 7});
    await expect(getBalanceAtSlot(connection, owner)).resolves.toEqual({value: 7n, slot: 4242});
  });

  it('getTokenAccountsAtSlot returns the accounts and the context slot', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    (connection.getParsedTokenAccountsByOwner as jest.Mock).mockResolvedValueOnce({context: {slot: 99}, value: []});
    await expect(getTokenAccountsAtSlot(connection, owner)).resolves.toEqual({value: [], slot: 99});
  });

  it('re-review N2: a plain read and an at-slot read running together are NOT handed each other\'s promise', async () => {
    const connection = new Connection('https://api.mainnet-beta.solana.com');
    (connection.getBalance as jest.Mock).mockResolvedValueOnce(5);
    (connection.getBalanceAndContext as jest.Mock).mockResolvedValueOnce({context: {slot: 12}, value: 6});
    const [plain, atSlot] = await Promise.all([getBalance(connection, owner), getBalanceAtSlot(connection, owner)]);
    expect(plain).toBe(5n);
    expect(atSlot).toEqual({value: 6n, slot: 12});
    (connection.getParsedTokenAccountsByOwner as jest.Mock)
      .mockResolvedValueOnce({context: {slot: 1}, value: []})
      .mockResolvedValueOnce({context: {slot: 13}, value: []});
    const [tokens, tokensAtSlot] = await Promise.all([getTokenAccounts(connection, owner), getTokenAccountsAtSlot(connection, owner)]);
    expect(tokens).toEqual([]);
    expect(tokensAtSlot).toEqual({value: [], slot: 13});
  });
});
