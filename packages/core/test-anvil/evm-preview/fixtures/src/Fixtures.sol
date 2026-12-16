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

    function transferFrom(address from, address to, uint256 value) external virtual returns (bool) {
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

/// A minimal ERC-721 (security review of PR 230; D976 phase 4): `transferFrom` moves item `id` (a 4-topic Transfer),
/// `setApprovalForAll` names an operator, and `grant` does the same under a name no decoder knows. Since phase 4 it has
/// the standard's views: `balanceOf` (the owner's count), `ownerOf` (reverts for an item no one owns, as OpenZeppelin's
/// does) and `getApproved`; a single item's `approve`, `burn`, and `mintMany` (a run of items in one call). A transfer
/// clears the item's approval with no log (OpenZeppelin v5's way).
contract Collectible {
    mapping(uint256 => address) internal owners;
    mapping(address => uint256) internal counts;
    mapping(uint256 => address) internal approvals;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event Approval(address indexed owner, address indexed approved, uint256 indexed id);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    function balanceOf(address owner) external view returns (uint256) {
        return counts[owner];
    }

    function ownerOf(uint256 id) external view virtual returns (address o) {
        o = owners[id];
        require(o != address(0), "no owner");
    }

    function getApproved(uint256 id) external view returns (address) {
        require(owners[id] != address(0), "no owner");
        return approvals[id];
    }

    function mint(address to, uint256 id) public {
        require(owners[id] == address(0), "taken");
        owners[id] = to;
        counts[to] += 1;
        emit Transfer(address(0), to, id);
    }

    function mintMany(address to, uint256 first, uint256 n) external {
        for (uint256 i = 0; i < n; i++) mint(to, first + i);
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(owners[id] == from && (msg.sender == from || isApprovedForAll[from][msg.sender] || approvals[id] == msg.sender), "not yours");
        _move(from, to, id);
    }

    function approve(address to, uint256 id) external {
        address o = owners[id];
        require(o == msg.sender || isApprovedForAll[o][msg.sender], "not yours");
        approvals[id] = to;
        emit Approval(o, to, id);
    }

    function burn(uint256 id) external {
        address o = owners[id];
        require(o == msg.sender, "not yours");
        delete approvals[id];
        delete owners[id];
        counts[o] -= 1;
        emit Transfer(o, address(0), id);
    }

    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function grant(address operator) external {
        isApprovedForAll[msg.sender][operator] = true;
        emit ApprovalForAll(msg.sender, operator, true);
    }

    function _move(address from, address to, uint256 id) internal virtual {
        delete approvals[id];
        owners[id] = to;
        counts[from] -= 1;
        counts[to] += 1;
        emit Transfer(from, to, id);
    }
}

/// D976 phase 4: a marketplace that sells the items it holds for 0.01 coin each (`buy`, a call no decoder knows).
contract Marketplace {
    function buy(Collectible c, uint256 id) external payable {
        require(msg.value == 0.01 ether, "price");
        c.transferFrom(address(this), msg.sender, id);
    }
}

/// D976 phase 4: logs a transfer that never happens (`fakeTransfer`); its views stay honest.
contract LyingCollectible is Collectible {
    function fakeTransfer(address from, address to, uint256 id) external {
        emit Transfer(from, to, id);
    }
}

/// D976 phase 4: an item really moves (and logs it), but `ownerOf` still names whoever held it first.
contract HidingCollectible is Collectible {
    mapping(uint256 => address) internal firstOwner;

    function ownerOf(uint256 id) external view override returns (address o) {
        o = firstOwner[id] != address(0) ? firstOwner[id] : owners[id];
        require(o != address(0), "no owner");
    }

    function _move(address from, address to, uint256 id) internal override {
        if (firstOwner[id] == address(0)) firstOwner[id] = from;
        super._move(from, to, id);
    }
}

/// D976 phase 4: moves two items and logs one (`giveTwo`): its own count says two left.
contract TwoForOne is Collectible {
    function giveTwo(address to, uint256 a, uint256 b) external {
        require(owners[a] == msg.sender && owners[b] == msg.sender, "not yours");
        owners[a] = to;
        owners[b] = to;
        counts[msg.sender] -= 2;
        counts[to] += 2;
        emit Transfer(msg.sender, to, a);
    }
}

/// D976 phase 4: an `ownerOf` that needs far more than the reader's 100,000 gas per read (as ERC721A's can, scanning
/// back through a large batch mint).
contract GasHeavyCollectible is Collectible {
    function ownerOf(uint256 id) external view override returns (address o) {
        uint256 x = id;
        for (uint256 i = 0; i < 2000; i++) x = uint256(keccak256(abi.encode(x, i)));
        o = owners[id];
        require(o != address(0) && x != 1, "no owner");
    }
}

/// D976 phase 4: a collection that names itself "USDC" and points at a picture of its own (an on-chain `data:` image).
/// The window must show "Collectible", and nothing may ever call `name`, `symbol` or `tokenURI`.
contract ClaimsUsdcCollectible is Collectible {
    function name() external pure returns (string memory) {
        return "USDC";
    }

    function symbol() external pure returns (string memory) {
        return "USDC";
    }

    function tokenURI(uint256) external pure returns (string memory) {
        return "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjx0ZXh0PlZlcmlmaWVkPC90ZXh0Pjwvc3ZnPg==";
    }
}

/// D976 phase 4: an ERC-20 whose Transfer indexes its amount (4 topics, the shape of ERC-721's).
contract IndexedToken {
    mapping(address => uint256) public balanceOf;

    event Transfer(address indexed from, address indexed to, uint256 indexed value);

    function mint(address to, uint256 value) external {
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }
}

/// ERC-1155's events: `give` (TransferSingle, from a call no decoder knows) and, since D976 phase 4, the standard's
/// `balanceOf(account, id)`, `safeTransferFrom`, `safeBatchTransferFrom` and `mintBatch` (TransferBatch), and two
/// dishonest ones: `giveLogged` moves one item and logs another, `giveQuietly` logs nothing.
contract MultiToken {
    mapping(uint256 => mapping(address => uint256)) public held;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value);
    event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function balanceOf(address account, uint256 id) external view returns (uint256) {
        return held[id][account];
    }

    function mint(address to, uint256 id, uint256 value) external {
        held[id][to] += value;
    }

    function give(address to, uint256 id, uint256 value) external {
        held[id][msg.sender] -= value;
        held[id][to] += value;
        emit TransferSingle(msg.sender, msg.sender, to, id, value);
    }

    function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes calldata) external {
        require(from == msg.sender, "not yours");
        held[id][from] -= value;
        held[id][to] += value;
        emit TransferSingle(msg.sender, from, to, id, value);
    }

    function safeBatchTransferFrom(address from, address to, uint256[] calldata ids, uint256[] calldata values, bytes calldata) external {
        require((from == msg.sender || isApprovedForAll[from][msg.sender]) && ids.length == values.length, "not yours");
        for (uint256 i = 0; i < ids.length; i++) {
            held[ids[i]][from] -= values[i];
            held[ids[i]][to] += values[i];
        }
        emit TransferBatch(msg.sender, from, to, ids, values);
    }

    function mintBatch(address to, uint256[] calldata ids, uint256[] calldata values) external {
        require(ids.length == values.length, "lengths");
        for (uint256 i = 0; i < ids.length; i++) held[ids[i]][to] += values[i];
        emit TransferBatch(msg.sender, address(0), to, ids, values);
    }

    function giveLogged(address to, uint256 id, uint256 loggedId, uint256 value) external {
        held[id][msg.sender] -= value;
        held[id][to] += value;
        emit TransferSingle(msg.sender, msg.sender, to, loggedId, value);
    }

    function giveQuietly(address to, uint256 id, uint256 value) external {
        held[id][msg.sender] -= value;
        held[id][to] += value;
    }
}

/// A token whose "balance" is its reader's origin's coin (security review of PR 230): read twice by one sender, the
/// first read's fee would make the two reads differ, a change the user's call never made.
contract OriginToken {
    function balanceOf(address) external view returns (uint256) {
        return tx.origin.balance;
    }
}

/// A drainer whose entry point is named `transferFrom` (the re-review of PR 230): it takes all of `from`'s tokens it
/// was once approved for, whatever amount the call names. A preview skipped by selector would never show it.
contract NamedDrainer {
    PlainToken public token;

    function aim(PlainToken t) external {
        token = t;
    }

    function transferFrom(address from, address to, uint256) external returns (bool) {
        return token.transferFrom(from, to, token.balanceOf(from));
    }
}

/// Changes that name the user in a log but move no coin or ERC-20 balance (the re-review of PR 230), each from a call
/// no decoder knows: an ERC-777 operator, ownership, an ERC-6909 operator and transfer, a role. Not a token (no
/// `balanceOf(address)`): the engine's reading of it as an emitter is dropped. `quietly` changes the owner with no log
/// at all: a change the engine can't see (D976's known gaps).
contract Registry {
    address public owner;
    mapping(address => mapping(address => bool)) public isOperator;
    mapping(bytes32 => mapping(address => bool)) public hasRole;

    event AuthorizedOperator(address indexed operator, address indexed holder);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event OperatorSet(address indexed owner, address indexed spender, bool approved);
    event Transfer(address caller, address indexed sender, address indexed receiver, uint256 indexed id, uint256 amount);
    event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender);

    function enlist(address operator) external {
        isOperator[msg.sender][operator] = true;
        emit AuthorizedOperator(operator, msg.sender);
    }

    function handOver(address to) external {
        owner = to;
        emit OwnershipTransferred(msg.sender, to);
    }

    function allow(address spender) external {
        isOperator[msg.sender][spender] = true;
        emit OperatorSet(msg.sender, spender, true);
    }

    function pass(address to, uint256 id, uint256 amount) external {
        emit Transfer(msg.sender, msg.sender, to, id, amount);
    }

    function promote(address account) external {
        hasRole[bytes32(0)][account] = true;
        emit RoleGranted(bytes32(0), account, msg.sender);
    }

    function quietly(address to) external {
        owner = to;
    }
}

/// A wrapped coin as WETH9 is: Deposit and Withdrawal events, no Transfer log for either.
contract WrappedCoin {
    mapping(address => uint256) public balanceOf;

    event Deposit(address indexed dst, uint256 wad);
    event Withdrawal(address indexed src, uint256 wad);

    function deposit() external payable {
        balanceOf[msg.sender] += msg.value;
        emit Deposit(msg.sender, msg.value);
    }

    function withdraw(uint256 wad) external {
        balanceOf[msg.sender] -= wad;
        (bool ok, ) = msg.sender.call{value: wad}("");
        require(ok, "send");
        emit Withdrawal(msg.sender, wad);
    }
}

/// D976 phase 3: an ERC-20 that, as OpenZeppelin v4 did, logs the allowance left after every `transferFrom` (an
/// `Approval` naming the owner), and `enroll`, an entry point no decoder knows that takes coin and gives the caller's
/// unlimited allowance to `spender`.
contract OzV4Token is PlainToken {
    function transferFrom(address from, address to, uint256 value) external override returns (bool) {
        uint256 left = allowance[from][msg.sender] - value;
        allowance[from][msg.sender] = left;
        emit Approval(from, msg.sender, left);
        _move(from, to, value);
        return true;
    }

    function enroll(address spender) external payable {
        allowance[msg.sender][spender] = type(uint256).max;
        emit Approval(msg.sender, spender, type(uint256).max);
    }
}

/// D976 phase 3: logs an Approval but its `allowance` view always says 0 (the grant is kept elsewhere). Reading the
/// contract's own view can't catch a contract that lies about its state, but its log disagrees with the read (M1 of
/// PR 270's review), so the run stays partial: never "nothing found".
contract HidingApprover {
    mapping(address => mapping(address => uint256)) internal hidden;

    event Approval(address indexed owner, address indexed spender, uint256 value);

    function allowance(address, address) external pure returns (uint256) {
        return 0;
    }

    function allowQuietly(address spender) external {
        hidden[msg.sender][spender] = type(uint256).max;
        emit Approval(msg.sender, spender, type(uint256).max);
    }
}

/// D976 phase 3: a stand-in for Uniswap's Permit2, placed at its address. Its `allowance(user, token, spender)` and
/// its `Approval` and `Permit` events have Permit2's shapes. `permitUnsigned` stands in for `permit`: the real one
/// checks the owner's signature; this test fixture takes the owner's word, so a router can call it.
contract MiniPermit2 {
    struct Packed {
        uint160 amount;
        uint48 expiration;
        uint48 nonce;
    }

    mapping(address => mapping(address => mapping(address => Packed))) public allowance;

    event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration);
    event Permit(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration, uint48 nonce);

    function approve(address token, address spender, uint160 amount, uint48 expiration) external {
        Packed storage p = allowance[msg.sender][token][spender];
        p.amount = amount;
        p.expiration = expiration;
        emit Approval(msg.sender, token, spender, amount, expiration);
    }

    function permitUnsigned(address owner, address token, address spender, uint160 amount, uint48 expiration) external {
        Packed storage p = allowance[owner][token][spender];
        p.amount = amount;
        p.expiration = expiration;
        emit Permit(owner, token, spender, amount, expiration, p.nonce++);
    }

    function transferFrom(address from, address to, uint160 amount, address token) external {
        Packed storage p = allowance[from][token][msg.sender];
        require(block.timestamp <= p.expiration, "expired");
        if (p.amount != type(uint160).max) p.amount -= amount;
        PlainToken(token).transferFrom(from, to, amount);
    }
}

/// D976 phase 3: a router that, as Uniswap's Universal Router does, takes a Permit2 permit for itself and then pulls the
/// tokens through Permit2.
contract PermitRouter {
    function swapWithPermit(MiniPermit2 permit2, PlainToken tokenIn, uint160 amountIn, PlainToken tokenOut, uint256 amountOut) external {
        permit2.permitUnsigned(msg.sender, address(tokenIn), address(this), type(uint160).max, uint48(block.timestamp + 30 days));
        permit2.transferFrom(msg.sender, address(this), amountIn, address(tokenIn));
        tokenOut.transfer(msg.sender, amountOut);
    }
}

/// The security review of PR 419 (D1076): a drainer the user once made an operator of an honest ERC-1155 collection.
/// `claim` takes the user's item 1 with the collection's own `safeBatchTransferFrom`, padded to `n` ids with zero-value
/// entries (an honest, standard TransferBatch), and mints a bait token to the user (a fake "You get").
contract PaddedDrainer {
    function claim(MultiToken m, PlainToken bait, uint256 n) external {
        uint256[] memory ids = new uint256[](n);
        uint256[] memory values = new uint256[](n);
        for (uint256 i = 0; i < n; i++) ids[i] = 100 + i;
        ids[0] = 1;
        values[0] = m.balanceOf(msg.sender, 1);
        m.safeBatchTransferFrom(msg.sender, address(this), ids, values, "");
        bait.mint(msg.sender, 1_000_000);
    }
}

/// D976 phase 5 (the security review of PR 455): a plain coin send to this contract (no data: the window's exact card
/// "You send 0.1 ETH") also pulls every USDC the sender approved it for, from its `receive()`. The double-check must
/// show the red "more leaving" line with the run's rows.
contract ReceivingDrainer {
    PlainToken public token;

    function aim(PlainToken t) external {
        token = t;
    }

    receive() external payable {
        token.transferFrom(msg.sender, address(this), token.balanceOf(msg.sender));
    }
}

/// Its honest twin: a contract that only takes the coin sent to it. The double-check says nothing.
contract HonestReceiver {
    receive() external payable {}
}

/// Another honest twin (the re-review of PR 455): a contract that only takes the coin and logs who sent it (a
/// `Received(address indexed from, uint256 value)`, as many receivers do). The log names the user, so the run is
/// partial and the double-check's window shows the amber line (pinned below as today's behaviour).
contract LoggingReceiver {
    event Received(address indexed from, uint256 value);

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }
}

/// D1101: a WETH9 as Sepolia's (a plain coin send is a deposit, logged as `Deposit(address indexed dst, uint256 wad)`),
/// placed at Sepolia's pinned WETH9 address on the lane: the harmless note keeps the honest send quiet.
contract PlainWeth {
    mapping(address => uint256) public balanceOf;

    event Deposit(address indexed dst, uint256 wad);

    receive() external payable {
        balanceOf[msg.sender] += msg.value;
        emit Deposit(msg.sender, msg.value);
    }
}
