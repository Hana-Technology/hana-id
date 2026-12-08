// SPDX-License-Identifier: MIT
// Test-only contracts for the EVM preview's anvil lane: honest tokens and deliberately dishonest ones. Never deployed
// to any network; placed on a local anvil by the tests. No immutables or constructors: `anvil_setCode` places runtime
// code only, and every value lives in storage set by a call.
pragma solidity 0.8.28;

/// A minimal ERC-20 that anyone can mint (a test fixture).
contract PlainToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function mint(address to, uint256 value) external {
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value;
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) internal virtual {
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}

/// Fee on transfer: 10% of every move is burned, and the log states only what arrives. A sum of logs says 90; the
/// sender's balance falls by 100.
contract FeeToken is PlainToken {
    function _move(address from, address to, uint256 value) internal override {
        uint256 fee = value / 10;
        balanceOf[from] -= value;
        balanceOf[to] += value - fee;
        emit Transfer(from, to, value - fee);
    }
}

/// Lying logs: every move logs an amount of 1, whatever moved; `fakeTransfer` logs a transfer that never happens.
contract LyingToken is PlainToken {
    function _move(address from, address to, uint256 value) internal override {
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, 1);
    }

    function fakeTransfer(address from, address to, uint256 value) external {
        emit Transfer(from, to, value);
    }
}

/// Rebasing: a balance is shares times an index, and `rebase` moves every balance with no log at all.
contract RebasingToken {
    mapping(address => uint256) public shares;
    uint256 public index;

    function mint(address to, uint256 amount) external {
        shares[to] += amount;
    }

    function balanceOf(address account) external view returns (uint256) {
        return shares[account] * (index == 0 ? 1e18 : index) / 1e18;
    }

    function rebase(uint256 newIndex) external {
        index = newIndex;
    }
}

/// A token whose balanceOf can't be read (it reverts), and one that answers with 64 bytes.
contract UnreadableToken {
    event Transfer(address indexed from, address indexed to, uint256 value);

    function balanceOf(address) external pure returns (uint256) {
        revert("no");
    }

    function touch(address account) external {
        emit Transfer(account, address(this), 1);
    }
}

/// A token that claims a well-known symbol: the window must still call it unlisted.
contract ClaimsUsdc is PlainToken {
    function symbol() external pure returns (string memory) {
        return "USDC";
    }

    function decimals() external pure returns (uint8) {
        return 6;
    }
}

/// A router: swaps through approvals and its own stock; takes coin; refunds coin.
contract Router {
    function swap(PlainToken tokenIn, uint256 amountIn, PlainToken tokenOut, uint256 amountOut) external {
        tokenIn.transferFrom(msg.sender, address(this), amountIn);
        tokenOut.transfer(msg.sender, amountOut);
    }

    function swapForCoin(PlainToken tokenIn, uint256 amountIn, uint256 coinOut) external {
        tokenIn.transferFrom(msg.sender, address(this), amountIn);
        payable(msg.sender).transfer(coinOut);
    }

    /// Takes the coin sent and, when `pull` > 0, an old approval of `token` (window B of the design).
    function execute(PlainToken token, uint256 pull) external payable {
        if (pull > 0) token.transferFrom(msg.sender, address(this), pull);
    }

    /// Takes the coin sent and sends `refund` of it back.
    function deposit(uint256 refund) external payable {
        if (refund > 0) payable(msg.sender).transfer(refund);
    }

    function poke(LyingToken token, address victim, uint256 value) external {
        token.fakeTransfer(victim, address(this), value);
    }

    function pokeMany(LyingToken[] calldata tokens, address victim) external {
        for (uint256 i = 0; i < tokens.length; i++) tokens[i].fakeTransfer(victim, address(this), 1);
    }

    function rebase(RebasingToken token, uint256 newIndex) external {
        token.rebase(newIndex);
    }

    function touch(UnreadableToken token) external {
        token.touch(msg.sender);
    }

    receive() external payable {}
}

/// A "red pill": drains an approved token only when the block looks real. `mode` picks the one test it makes:
/// 1 base fee, 2 fee recipient, 3 prevrandao, 4 gas price, 0 all four.
contract RedPill {
    function claim(PlainToken token, uint256 mode) external {
        bool simulated = ((mode == 0 || mode == 1) && block.basefee == 0) || ((mode == 0 || mode == 2) && block.coinbase == address(0))
            || ((mode == 0 || mode == 3) && block.prevrandao == 0) || ((mode == 0 || mode == 4) && tx.gasprice == 0);
        if (simulated) return;
        token.transferFrom(msg.sender, address(this), token.balanceOf(msg.sender));
    }
}

/// A time switch: drains only from `at` on (the documented gap: a test run can't see the future).
contract TimeBomb {
    uint256 public at;

    function arm(uint256 when) external {
        at = when;
    }

    function claim(PlainToken token) external {
        if (block.timestamp < at) return;
        token.transferFrom(msg.sender, address(this), token.balanceOf(msg.sender));
    }
}

/// Failures: a revert with a reason, and a loop that runs out of gas.
contract Reverter {
    function fail() external pure {
        revert("nope: deadline passed");
    }

    function burn() external view returns (uint256 n) {
        while (gasleft() > 0) n++;
    }
}

/// A minimal collectible with ERC-721's events (security review of PR 230): `transferFrom` moves item `id` (a
/// 4-topic Transfer), `setApprovalForAll` names an operator, and `grant` does the same under a name no decoder knows.
/// The engine reads no collectible's balance: a run that logs these is partial, never "nothing found".
contract Collectible {
    mapping(uint256 => address) public ownerOf;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
        emit Transfer(address(0), to, id);
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(ownerOf[id] == from && (msg.sender == from || isApprovedForAll[from][msg.sender]), "not yours");
        ownerOf[id] = to;
        emit Transfer(from, to, id);
    }

    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function grant(address operator) external {
        isApprovedForAll[msg.sender][operator] = true;
        emit ApprovalForAll(msg.sender, operator, true);
    }
}

/// ERC-1155's TransferSingle, from a call no decoder knows (`give`).
contract MultiToken {
    mapping(uint256 => mapping(address => uint256)) public held;

    event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value);

    function mint(address to, uint256 id, uint256 value) external {
        held[id][to] += value;
    }

    function give(address to, uint256 id, uint256 value) external {
        held[id][msg.sender] -= value;
        held[id][to] += value;
        emit TransferSingle(msg.sender, msg.sender, to, id, value);
    }
}

/// A token whose "balance" is its reader's origin's coin (security review of PR 230): read twice by one sender, the
/// first read's fee would make the two reads differ, a change the user's call never made.
contract OriginToken {
    function balanceOf(address) external view returns (uint256) {
        return tx.origin.balance;
    }
}
