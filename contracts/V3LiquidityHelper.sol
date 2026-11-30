// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IERC20Min {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IUniswapV3PoolMint {
    function mint(
        address recipient,
        int24 tickLower,
        int24 tickUpper,
        uint128 amount,
        bytes calldata data
    ) external returns (uint256 amount0, uint256 amount1);
}

/// @notice Minimal Uniswap V3 liquidity helper for testnet mock pools.
/// Testnet has no NonfungiblePositionManager for the busiest factory, and an
/// EOA cannot call pool.mint directly (the pool calls back into the caller),
/// so this helper implements uniswapV3MintCallback and holds the position.
contract V3LiquidityHelper {
    address public immutable owner;
    address public activePool;

    constructor() {
        owner = msg.sender;
    }

    struct MintCallbackData {
        address token0;
        address token1;
        address payer;
    }

    function uniswapV3MintCallback(
        uint256 amount0Owed,
        uint256 amount1Owed,
        bytes calldata data
    ) external {
        require(msg.sender == activePool, "callback only from active pool");
        MintCallbackData memory d = abi.decode(data, (MintCallbackData));
        // Tokens are owed to the pool (msg.sender of this callback).
        if (amount0Owed > 0) {
            IERC20Min(d.token0).transferFrom(d.payer, msg.sender, amount0Owed);
        }
        if (amount1Owed > 0) {
            IERC20Min(d.token1).transferFrom(d.payer, msg.sender, amount1Owed);
        }
    }

    function mint(
        address pool,
        address token0,
        address token1,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity
    ) external returns (uint256 amount0, uint256 amount1) {
        require(msg.sender == owner, "not owner");
        activePool = pool;
        bytes memory data = abi.encode(
            MintCallbackData({token0: token0, token1: token1, payer: msg.sender})
        );
        (amount0, amount1) = IUniswapV3PoolMint(pool).mint(
            address(this),
            tickLower,
            tickUpper,
            liquidity,
            data
        );
        activePool = address(0);
    }

    /// @notice Recover tokens held by this helper (e.g. position proceeds).
    function withdraw(address token, address to, uint256 amount) external {
        require(msg.sender == owner, "not owner");
        IERC20Min(token).transfer(to, amount);
    }
}
