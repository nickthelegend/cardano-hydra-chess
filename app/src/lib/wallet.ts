// Player wallet abstraction. Phase 1 (devnet): MeshWallet over a cli-type
// ed25519 payment key (the demo *-funds keys). The interface is deliberately
// tiny so a CIP-30 browser wallet can slot in for Preprod later (Phase 6).
import { MeshWallet, resolvePaymentKeyHash, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";

export interface PlayerWallet {
  /** enterprise address (addr_test1v…) */
  address: string;
  /** payment key hash (hex) — used in the escrow datum */
  pkh: string;
  /** sign a tx; partial=true leaves room for the other player's signature */
  signTx(cborHex: string, partial?: boolean): Promise<string>;
}

export async function devnetWallet(skeyCborHex: string): Promise<PlayerWallet> {
  const wallet = new MeshWallet({
    networkId: 0,
    key: { type: "cli", payment: skeyCborHex },
  });
  await wallet.init();
  // MeshWallet derives a BASE address for cli keys, but the devnet funds live
  // at the ENTERPRISE address of the same payment key — derive it explicitly.
  const pkh = resolvePaymentKeyHash(await wallet.getChangeAddress());
  const address = serializeAddressObj(pubKeyAddress(pkh), 0);
  return {
    address,
    pkh,
    signTx: (cborHex, partial = false) => Promise.resolve(wallet.signTx(cborHex, partial)),
  };
}

/** Wrap a raw signed tx cbor as the TextEnvelope hydra's NewTx expects. */
export const asEnvelope = (cborHex: string) => ({
  type: "Tx ConwayEra",
  description: "",
  cborHex,
});
