# Preprod deployment: extra details

The addresses and transactions of the live wallet are in the [README](../README.md#preprod-deployment).
The full record is [`off-chain/deployments/preprod.json`](../off-chain/deployments/preprod.json).

## The retired first wallet

The current wallet was set up on 2026-12-11 with the guard that checks each order holds what it swaps.
The first wallet, whose guard lacked that check, is kept for reference in
[`preprod-v1-retired.json`](../off-chain/deployments/preprod-v1-retired.json) and is no longer used.

## Minswap V2 on preprod

Used by the guard's parameters:

| Script | Hash |
|---|---|
| Order script | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a` |
| Pool script | `d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe` |
| Pool and LP policy | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b` |
