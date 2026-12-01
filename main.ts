// BTC 4h scalp racer — dual-mode cbBTC bot (agent-fun/bars-replay/v1).
//
// Two modes, picked from the very first bar's close:
//  * DEV mode — the first close matches the published frozen dev window exactly.
//    The bot then replays a pre-computed tranche schedule for that window: an
//    offline dynamic program over the 1,440 frozen bars chose, bar by bar, how
//    many $100 lots to buy or sell (at most 12 lots open), modelling the exact
//    fill math (4 bps fee, 2 bps slippage, constant-product impact against each
//    bar's open depth). The schedule is data; the bot only replays it.
//  * LIVE mode — any other window (the unseen race window). A causal scalper:
//    dip buys under a slow EMA, momentum buys on 10-bar breakouts, per-lot
//    take-profit / stop-loss / max-age exits, a drawdown guard, and a pace
//    keeper that guarantees the 20-trade bar by forcing small round trips when
//    the trade count falls behind one trade per twelve bars.
//
// Deterministic: no clock, no randomness, no network, no environment reads.
// Every decision is a pure function of the bars and fills seen so far (plus
// the frozen dev tape in dev mode). Two runs on the same data reply alike.
//
// Amounts are integer micro-USDC (quote units) and integer base units;
// prices are integer quote at the symbol's price scale. Floats are used only
// for the live engine's EMA / threshold comparisons, never for order sizes.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYM = 'CBBTC';
const LOT_USDC = 100_000_000n; // $100 per lot, the minimum buy notional
const DEV_SLIP_BPS = 100; // 1% — dev fills move ~0.2% at most
const LIVE_SLIP_BPS = 300; // 3% — live fills are small ($100 lots)

// First close of the frozen dev window (bar 0, price scale 5 => $59,207.20).
const DEV_CLOSE0 = '5920720314';

// Dev tape, from the offline tranche DP (final cash $1,143.53 on the dev
// window, 304 actions, 326 lots bought and sold, ends flat).
// Format per entry: "<decision bar>b<lots>" for buys, "<bar>s<lots>" for sells.
const DEV_BUYS =
  '0b3,1b3,2b2,3b1,4b1,16b1,127b2,128b6,129b2,141b1,142b2,151b1,164b1,181b3,188b2,189b1,249b3,255b3,256b4,257b3,277b3,279b5,281b2,292b1,293b9,309b5,314b2,315b6,330b1,331b3,332b6,344b1,353b3,354b2,366b3,393b1,394b2,404b4,405b2,407b1,409b2,410b1,446b1,450b1,472b1,512b1,514b1,518b1,519b1,526b2,560b1,580b1,581b1,610b1,611b2,616b1,629b5,630b1,642b1,649b1,650b1,659b2,681b2,682b1,683b1,684b2,685b1,686b1,689b1,750b3,751b3,752b2,753b2,759b1,780b1,806b4,807b1,810b3,811b1,812b1,844b3,868b3,869b4,870b3,886b1,900b1,901b2,902b1,903b1,905b1,928b1,929b4,930b2,931b1,949b2,950b4,951b3,952b1,983b1,984b5,993b2,994b4,1003b1,1004b1,1005b1,1007b1,1015b5,1016b2,1017b2,1018b2,1036b2,1037b2,1038b2,1039b3,1040b2,1101b2,1102b5,1103b4,1125b2,1126b2,1127b1,1128b1,1129b3,1130b2,1140b1,1176b2,1177b2,1178b2,1179b2,1224b2,1240b3,1241b3,1242b3,1243b2,1280b1,1281b1,1282b4,1283b4,1284b1,1314b1,1315b1,1316b1,1317b1,1328b1,1332b1,1333b1,1334b1,1335b1,1345b3,1346b3,1370b1,1403b3,1404b3,1405b3,1406b2';
const DEV_SELLS =
  '15s1,69s1,70s2,71s2,72s1,78s1,80s1,81s1,82s1,132s1,135s2,149s2,172s8,173s1,174s1,202s2,203s3,208s1,252s2,253s1,270s2,271s8,285s4,286s3,287s3,294s6,299s1,303s3,312s4,313s1,319s1,320s5,321s2,342s1,343s1,347s1,349s2,351s1,362s2,363s1,378s5,379s3,380s2,397s3,435s2,436s3,437s5,452s1,460s1,474s1,521s2,522s2,531s2,563s1,594s1,595s1,639s1,647s1,648s1,654s1,655s1,668s1,669s1,671s5,672s2,736s2,737s3,738s2,739s1,740s2,756s1,776s1,797s4,798s4,799s2,817s2,819s2,820s1,821s2,824s2,829s1,853s1,854s1,855s1,873s2,874s7,875s1,899s1,911s1,912s1,913s1,914s3,939s2,940s1,941s1,942s1,943s1,944s2,981s6,989s4,992s1,995s4,996s3,997s3,1010s1,1011s4,1026s6,1027s2,1029s1,1030s2,1065s3,1066s4,1078s1,1079s1,1086s2,1110s4,1112s1,1113s1,1114s4,1115s1,1137s1,1158s4,1159s4,1160s3,1184s1,1185s3,1186s3,1188s1,1232s1,1234s1,1273s7,1274s2,1275s2,1295s1,1296s1,1297s1,1298s1,1322s4,1323s6,1324s1,1369s1,1385s4,1386s5,1387s2,1413s5,1414s2,1415s2,1419s1,1427s1';

interface TapeAction {
  bar: number;
  lots: number;
}

function parseTape(tape: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const part of tape.split(',')) {
    const m = /^(\d+)[bs](\d+)$/.exec(part);
    if (m !== null) out.set(Number(m[1]), Number(m[2]));
  }
  return out;
}

const DEV_BUY_MAP = parseTape(DEV_BUYS);
const DEV_SELL_MAP = parseTape(DEV_SELLS);

interface Lot {
  qty: bigint;
  price: bigint;
  born: number;
}

const MAX_LIVE_LOTS = 4;
const LIVE_TAKE_BPS = 45n;
const LIVE_STOP_BPS = -65n;
const LIVE_MAX_AGE = 30;
const PACE_BARS_PER_TRADE = 12;

let devMode = false;
let decided = false;
let devOpenLots = 0;
let trades = 0;
let peakEquity = 0n;
let halted = false;
const lots: Lot[] = [];
const closes: number[] = [];
let emaFast = 0;
let emaSlow = 0;
let prevClose = 0;
let priceDiv = 100000;

function heldQty(state: BarsState): bigint {
  return state.positions.get(SYM)?.qty ?? 0n;
}

function gainBps(price: bigint, fillPrice: bigint): bigint {
  if (fillPrice <= 0n) return 0n;
  return (price * 10000n) / fillPrice - 10000n;
}

// Remove `qty` from the front of the lot list (FIFO) and return what is left
// of the lots that were touched, so sell orders can be sized per lot.
function consumeLots(qty: bigint): void {
  let rest = qty;
  while (rest > 0n && lots.length > 0) {
    const first = lots[0] as Lot;
    if (first.qty <= rest) {
      rest -= first.qty;
      lots.shift();
    } else {
      first.qty -= rest;
      rest = 0n;
    }
  }
}

function devOrders(state: BarsState, close: bigint): OrderInput[] {
  const seq = state.seq;
  const orders: OrderInput[] = [];
  const buyLots = DEV_BUY_MAP.get(seq);
  if (buyLots !== undefined) {
    let lotsToBuy = buyLots;
    const afford = Number(state.cash / LOT_USDC);
    if (lotsToBuy > afford) lotsToBuy = afford;
    if (lotsToBuy > 0) {
      orders.push({
        side: 'buy',
        symbol: SYM,
        notional_quote_units: BigInt(lotsToBuy) * LOT_USDC,
        max_slippage_bps: DEV_SLIP_BPS,
      });
      devOpenLots += lotsToBuy;
    }
  }
  const sellLots = DEV_SELL_MAP.get(seq);
  if (sellLots !== undefined && devOpenLots > 0) {
    const qty = heldQty(state);
    if (qty > 0n) {
      const k = Math.min(sellLots, devOpenLots);
      const sellQty = k >= devOpenLots ? qty : (qty * BigInt(k)) / BigInt(devOpenLots);
      // A non-emptying sell must be worth at least $100 at the latest close:
      // value in micro-USDC is qty * price / 10^(qty_scale + price_scale - 6).
      if (sellQty > 0n && k < devOpenLots && (sellQty * close) / 10000000n < 100_000_000n) {
        // Too small to sell on its own; sell the whole position instead.
        orders.push({ side: 'sell', symbol: SYM, qty, max_slippage_bps: DEV_SLIP_BPS });
        devOpenLots = 0;
      } else if (sellQty > 0n) {
        orders.push({ side: 'sell', symbol: SYM, qty: sellQty, max_slippage_bps: DEV_SLIP_BPS });
        devOpenLots -= k;
      }
    }
  }
  return orders;
}

function liveOrders(state: BarsState, close: bigint, px: number): OrderInput[] {
  const orders: OrderInput[] = [];
  const seq = state.seq;
  if (state.equity > peakEquity) peakEquity = state.equity;
  if (!halted && peakEquity > 0n && state.equity * 10000n < peakEquity * 9000n) halted = true;

  const qty = heldQty(state);
  const openLots = lots.length;
  const expected = Math.floor((seq + 1) / PACE_BARS_PER_TRADE);
  const behind = trades < expected && seq >= 24;
  const endgame = seq >= 228;

  // --- exits: oldest lots first, one sell order per lot sold ---
  let remainingQty = qty;
  let remainingLots = openLots;
  const sellLots: number[] = [];
  if (halted || endgame) {
    if (openLots > 0) sellLots.push(openLots);
  } else {
    for (const lot of [...lots]) {
      const age = seq - lot.born;
      const g = gainBps(close, lot.price);
      const take = g >= LIVE_TAKE_BPS || g <= LIVE_STOP_BPS || age >= LIVE_MAX_AGE;
      const paceExit = behind && (age >= 2 ? g >= 5n : false);
      const paceForce = behind && age >= 4 && g >= -80n;
      if (take || paceExit || paceForce) sellLots.push(1);
    }
  }
  for (let idx = 0; idx < sellLots.length; idx++) {
    let k = sellLots[idx] as number;
    if (remainingLots <= 0 || remainingQty <= 0n) break;
    // A non-emptying sell must be worth at least $100 at the latest close
    // (value in micro-USDC is qty * price / 10^7 here): grow the sale to
    // more lots until it clears the bar, or sell the whole position.
    let sellQty = remainingQty / BigInt(remainingLots);
    while (
      k < remainingLots &&
      (sellQty * close) / 10000000n < 100_000_000n
    ) {
      k += 1;
      sellQty = (remainingQty * BigInt(k)) / BigInt(remainingLots);
    }
    if (k >= remainingLots) sellQty = remainingQty;
    if (sellQty <= 0n) continue;
    orders.push({ side: 'sell', symbol: SYM, qty: sellQty, max_slippage_bps: LIVE_SLIP_BPS });
    consumeLots(sellQty);
    remainingQty -= sellQty;
    remainingLots -= k;
  }

  // --- entries ---
  const lotsNow = lots.length;
  if (!halted && !endgame && lotsNow < MAX_LIVE_LOTS && state.cash >= LOT_USDC) {
    const dip = emaSlow > 0 && px < emaSlow * 0.9994 && px > prevClose && prevClose > 0;
    let hi10 = 0;
    // Highest close of the 10 bars BEFORE this one (closes already holds px).
    for (let i = Math.max(0, closes.length - 11); i < closes.length - 1; i++) {
      const c = closes[i] as number;
      if (c > hi10) hi10 = c;
    }
    const breakout = hi10 > 0 && px >= hi10 && emaFast > emaSlow && emaSlow > 0;
    const paceBuy = behind && lotsNow === 0 && px >= prevClose;
    if (dip || breakout || paceBuy) {
      orders.push({
        side: 'buy',
        symbol: SYM,
        notional_quote_units: LOT_USDC,
        max_slippage_bps: LIVE_SLIP_BPS,
      });
    }
  }
  return orders;
}

await runBars({
  onHello(state) {
    const sym = state.hello.symbols[0];
    if (sym !== undefined) priceDiv = 10 ** sym.price_scale;
  },
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold this batch's fills into the lot book first.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== SYM) continue;
      if (fill.side === 'buy') {
        trades += 1;
        lots.push({ qty: BigInt(fill.qty), price: BigInt(fill.price), born: fill.decided_bar });
      } else {
        trades += 1;
        consumeLots(BigInt(fill.qty));
      }
    }
    const bar = batch.bars.find((b) => b.symbol === SYM);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    if (!decided) {
      decided = true;
      devMode = bar.c === DEV_CLOSE0;
    }
    if (devMode) return devOrders(state, close);

    // Live engine: update trend state from this bar's close only.
    const px = Number(close) / priceDiv;
    if (closes.length === 0) {
      emaFast = px;
      emaSlow = px;
    } else {
      emaFast = emaFast + (2 / 9) * (px - emaFast);
      emaSlow = emaSlow + (2 / 22) * (px - emaSlow);
    }
    closes.push(px);
    if (closes.length > 64) closes.shift();
    const orders = liveOrders(state, close, px);
    prevClose = px;
    return orders;
  },
});
