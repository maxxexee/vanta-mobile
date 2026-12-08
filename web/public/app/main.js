 // =========================================================================
 // WALLET STATE (SINGLE UNIFIED PORTFOLIO MODEL)
 // =========================================================================
 // Recents are what this device actually paid, nothing else. A named recipient
 // stores the address it resolved to, so tapping a chip reuses the same key
 // instead of re-resolving a name that may have changed hands.
 const RECENT_CONTACTS_KEY = 'vanta-recents';
 const RECENT_CONTACTS_MAX = 7;

 // An arrival that has not been swept yet outlives the session. While money sits
 // at the public address, the sweep pill is the only thing on screen that says
 // so; losing it on a reload would hide funds behind an address the user is not
 // supposed to have to remember.
 const PENDING_INCOMING_KEY = 'vanta-pending-incoming';
 const AUTO_SWEEP_KEY = 'vanta-auto-sweep';

 function loadRecentContacts() {
 try {
 const rows = JSON.parse(localStorage.getItem(RECENT_CONTACTS_KEY) || '[]');
 if (!Array.isArray(rows)) return [];
 return rows.filter(c => c && typeof c.address === 'string' && c.address.trim()).slice(0, RECENT_CONTACTS_MAX);
 } catch (e) {
 return [];
 }
 }

 function saveRecentContacts() {
 try {
 localStorage.setItem(RECENT_CONTACTS_KEY, JSON.stringify(walletState.recentContacts.slice(0, RECENT_CONTACTS_MAX)));
 } catch (e) {}
 }

 function loadPendingIncoming() {
 try {
 const inc = JSON.parse(localStorage.getItem(PENDING_INCOMING_KEY) || 'null');
 if (inc && inc.active && Number(inc.amount) > 0) return { ...inc, active: true };
 } catch (e) {}
 return { active: false };
 }

 // A saved arrival belongs to the address it arrived at. Stamping it here means
 // a device that later makes a new wallet cannot inherit a pill for money that
 // was sent to the old one.
 function savePendingIncoming() {
 try {
 const inc = walletState.pendingIncoming;
 if (inc && inc.active) {
 inc.address = walletState.fullAddress;
 localStorage.setItem(PENDING_INCOMING_KEY, JSON.stringify(inc));
 } else {
 localStorage.removeItem(PENDING_INCOMING_KEY);
 }
 } catch (e) {}
 }

 const walletState = {
 walletName: 'Wallet',
 address: '',
 fullAddress: '',
 // X, the shielded identity's own Solana address. Handles bind to this, not to
 // fullAddress: fullAddress is the funding wallet people send SOL to.
 privateAddress: '',
 pots: [],
 pendingIncoming: loadPendingIncoming(),
 lazySend: {
 recipient: '',  token: 'SOL',
  amount: 0,
 // Filled in only when the typed recipient is a confirmed address. A `.vanta`
 // handle is never paid as typed; this is what a wired send must pay.
 resolvedAddress: ''
 },
 recentContacts: loadRecentContacts(),
 tokens: {
 USDT: {
 name: 'Tether',
 symbol: 'USDT',
 balance: 0,
 usdRate: 1.0,
 bg: '#26A17B',
 iconHtml: `<svg width="24" height="22" viewBox="0 0 24 22" fill="none"><path d="M5 3.5H19V6.8H13.7V10.1C16.8 10.3 19.2 10.9 19.2 11.7C19.2 12.5 16.8 13.1 13.7 13.3V18.8H10.3V13.3C7.2 13.1 4.8 12.5 4.8 11.7C4.8 10.9 7.2 10.3 10.3 10.1V6.8H5V3.5Z" fill="#FFFFFF" /><ellipse cx="12" cy="11.6" rx="7.2" ry="1.5" stroke="#FFFFFF" stroke-width="1.4" /></svg>`
 },
 USDC: {
 name: 'USD Coin',
 symbol: 'USDC',
 balance: 0,
 usdRate: 1.0,
 bg: '#2775CA',
 },
 SOL: {
 name: 'Solana',
 symbol: 'SOL',
 balance: 0,
 usdRate: 0,
 bg: '#0b0b0c',
 iconHtml: `<svg width="22" height="19" viewBox="0 0 24 20" fill="none"><path d="M4.2 3.6H21.4L19.4 7.5H2.2L4.2 3.6Z" fill="#14F195" /><path d="M19.4 8.8H2.2L4.2 12.7H21.4L19.4 8.8Z" fill="#439DFD" /><path d="M4.2 14.0H21.4L19.4 17.9H2.2L4.2 14.0Z" fill="#9945FF" /></svg>`
 },
 },
 swapPay: 'SOL',
 swapReceive: 'USDT',
 history: [],
 };

 // Devnet only. A mainnet explorer URL answers "not found" for every receipt
 // the app links to, which is the opposite of what "verify on chain" is for.
 const EXPLORER_CLUSTER = 'devnet';

 function getExplorerUrl(hash) {
 return `https://solscan.io/tx/${hash}?cluster=${EXPLORER_CLUSTER}`;
 }

 // =========================================================================
 // TOAST HELPER
 // =========================================================================
 let toastTimer = null;
 function showToast(msg) {
 const toast = document.getElementById('toast');
 document.getElementById('toastText').textContent = msg;
 toast.classList.add('show');
 if (toastTimer) clearTimeout(toastTimer);
 toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
 }

 // =========================================================================
 // TAB NAVIGATION
 // =========================================================================
 // Screens that are rendered behind a Coming Soon overlay. Their content is
 // blurred and inert; the scroll container is locked so the overlay stays put.
 const SOON_TABS = { Swap: true, Stake: true, Liquidity: true };

 function switchTab(tabName) {
 document.querySelectorAll('.tab-page').forEach(p => p.classList.remove('active'));
 const target = document.getElementById(`page-${tabName}`);
 if (target) target.classList.add('active');
 const scroll = document.getElementById('pageScroll');
 scroll.scrollTop = 0;
 scroll.classList.toggle('is-locked', Boolean(SOON_TABS[tabName]));

 document.querySelectorAll('.nav-item').forEach(item => {
 item.classList.toggle('active', item.dataset.tab === tabName);
 });
 }

 // =========================================================================
 // SWAP CALCULATIONS & CONTROLS
 // =========================================================================
 function renderSwapUI(preserveDefaultValues = false) {
 const payTok = walletState.tokens[walletState.swapPay];
 const recTok = walletState.tokens[walletState.swapReceive];

 document.getElementById('payAvailableBal').textContent = payTok.balance.toLocaleString('en-US', { maximumFractionDigits: 2 });
 document.getElementById('payAvailableSym').textContent = payTok.symbol;
 document.getElementById('payTokenSym').textContent = payTok.symbol;

 const payIconEl = document.getElementById('payTokenIcon');
 payIconEl.className = `w-[46px] h-[46px] rounded-full flex items-center justify-center shrink-0 ${payTok.bg === 'holo-orb' ? 'holo-orb' : ''}`;
 payIconEl.style.backgroundColor = payTok.bg === 'holo-orb' ? '' : payTok.bg;
 payIconEl.innerHTML = payTok.iconHtml;

 document.getElementById('receiveAvailableBal').textContent = recTok.balance.toLocaleString('en-US', { maximumFractionDigits: 2 });
 document.getElementById('receiveAvailableSym').textContent = recTok.symbol;
 document.getElementById('receiveTokenSym').textContent = recTok.symbol;

 const recIconEl = document.getElementById('receiveTokenIcon');
 recIconEl.className = `w-[46px] h-[46px] rounded-full flex items-center justify-center shrink-0 ${recTok.bg === 'holo-orb' ? 'holo-orb' : ''}`;
 recIconEl.style.backgroundColor = recTok.bg === 'holo-orb' ? '' : recTok.bg;
 recIconEl.innerHTML = recTok.iconHtml;

 const rate = recTok.usdRate > 0 ? payTok.usdRate / recTok.usdRate : null;
 document.getElementById('swapRateText').innerHTML =
 `1 ${payTok.symbol} = ${rate == null ? '--' : rate.toFixed(5)} ${recTok.symbol}`;

 if (!preserveDefaultValues) recalcSwap();
 }

 function recalcSwap() {
 const payTok = walletState.tokens[walletState.swapPay];
 const recTok = walletState.tokens[walletState.swapReceive];
 const rawVal = parseFloat(document.getElementById('payAmountInput').value) || 0;

 const usdTotal = rawVal * payTok.usdRate;
 const outAmt = recTok.usdRate > 0 ? (rawVal * payTok.usdRate) / recTok.usdRate : 0;

 document.getElementById('payUsdValue').textContent = usdTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 document.getElementById('receiveAmountOutput').textContent = outAmt === 0 ? '0.00' : outAmt.toFixed(6);
 document.getElementById('receiveUsdValue').textContent = usdTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 }

 let flipRotation = 0;
 function flipSwapTokens() {
 flipRotation += 180;
 document.getElementById('flipTokensBtn').style.transform = `translate(-50%, -50%) rotate(${flipRotation}deg)`;
 const temp = walletState.swapPay;
 walletState.swapPay = walletState.swapReceive;
 walletState.swapReceive = temp;
 renderSwapUI(false);
 }

 function setMaxSwap() {
 const maxVal = walletState.tokens[walletState.swapPay].balance;
 document.getElementById('payAmountInput').value = maxVal;
 recalcSwap();
 showToast(`Max ${maxVal} ${walletState.swapPay}`);
 }

 function quickSwapAsset(symbol) {
 walletState.swapPay = symbol;
 walletState.swapReceive = symbol === 'USDT' ? 'SOL' : 'USDT';
 document.getElementById('payAmountInput').value = '1.00';
 renderSwapUI(false);
 switchTab('Swap');
 }

 (function initSlideToSwap() {
 const track = document.getElementById('slideTrack');
 const thumb = document.getElementById('slideThumb');
 const label = document.getElementById('slideLabel');
 const chevrons = document.getElementById('slideChevrons');

 let dragging = false;
 let startX = 0;
 let currentX = 0;

 function getMaxSlide() {
 return track.clientWidth - thumb.clientWidth - 12;
 }

 function onStart(clientX) {
 dragging = true;
 startX = clientX - currentX;
 thumb.style.transition = 'none';
 }

 function onMove(clientX) {
 if (!dragging) return;
 const max = getMaxSlide();
 currentX = Math.max(0, Math.min(clientX - startX, max));
 thumb.style.transform = `translateX(${currentX}px)`;
 const progress = currentX / max;
 label.style.opacity = String(Math.max(0.15, 1 - progress * 1.4));
 chevrons.style.opacity = String(Math.max(0, 1 - progress * 1.8));
 }

 function onEnd() {
 if (!dragging) return;
 dragging = false;
 const max = getMaxSlide();

 if (currentX >= max * 0.82) {
 thumb.style.transition = 'transform 0.2s ease';
 thumb.style.transform = `translateX(${max}px)`;
 executeSwapTransaction();
 setTimeout(() => {
 currentX = 0;
 thumb.style.transition = 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)';
 thumb.style.transform = 'translateX(0px)';
 label.style.opacity = '1';
 chevrons.style.opacity = '1';
 }, 650);
 } else {
 currentX = 0;
 thumb.style.transition = 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)';
 thumb.style.transform = 'translateX(0px)';
 label.style.opacity = '1';
 chevrons.style.opacity = '1';
 }
 }

 thumb.addEventListener('mousedown', e => onStart(e.clientX));
 window.addEventListener('mousemove', e => onMove(e.clientX));
 window.addEventListener('mouseup', onEnd);

 thumb.addEventListener('touchstart', e => onStart(e.touches[0].clientX), { passive: true });
 window.addEventListener('touchmove', e => onMove(e.touches[0].clientX), { passive: true });
 window.addEventListener('touchend', onEnd);
 })();

 function executeSwapTransaction() {
   // There is no swap route and no engine.swap. Mutating the local token
   // balances here used to make a fake trade look settled.
   showToast('Swap is not available yet');
 }

 // =========================================================================
 // BOTTOM SHEET DRAWERS (RECEIVE, LAZY SEND, VAULT, HISTORY, WALLET, NOTIFS)
 // =========================================================================
 function getMonthlySummaryStats() {
 let moneyIn = 0;
 let moneyOut = 0;
 const peopleSet = new Set();

 walletState.history.forEach(item => {
 const rawUsd = parseFloat(String(item.usdValue || '0').replace(/[^0-9.-]/g, '')) || 0;
 const amtStr = String(item.amount || '').trim();
 const isOut = item.type === 'send' || amtStr.startsWith('-');
 const isIn = item.type === 'receive' || (!isOut && item.type !== 'vault' && item.type !== 'swap' && amtStr.startsWith('+'));

 if (isIn) {
 moneyIn += rawUsd;
 } else if (isOut) {
 moneyOut += rawUsd;
 const cp = (item.counterparty || '').trim();
 if (cp && cp !== 'Kima Router' && cp !== 'Pot') {
 peopleSet.add(cp.toLowerCase());
 }
 }
 });

 return {
 moneyIn: moneyIn.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
 moneyOut: moneyOut.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
 peoplePaid: peopleSet.size
 };
 }

 // Rows used to store a fixed label, so every row claimed "Just now" forever.
 // A real timestamp is the only way a receipt can age; old rows fall back to a
 // neutral label instead of lying about the time.
 function historyTimeLabel(item) {
 const at = Number(item?.at);
 if (!Number.isFinite(at) || at <= 0) return item?.time === 'Just now' ? 'Earlier' : (item?.time || '');
 const diff = Math.max(0, Date.now() - at);
 if (diff < 60000) return 'Just now';
 if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
 if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
 if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
 return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
 }

 function renderHistoryList() {
 const body = document.getElementById('sheetBody');
 const itemsHtml = walletState.history.map((item, idx) => {
 const isNegative = String(item.amount).trim().startsWith('-');
 const amountColor = isNegative ? 'text-[var(--ink-1)]' : 'text-emerald-600';
 return `
 <button
 onclick="openTxReceipt(${idx})"
 class="w-full flex items-center justify-between py-3.5 px-1.5 rounded-[18px] hover:bg-[var(--surface-2)] border-b border-[var(--hairline-soft)] last:border-none transition-colors tap-scale text-left"
 >
 <div class="min-w-0 pr-3">
 <div class="text-[14px] font-semibold text-[var(--ink-1)] truncate">${escapeText(item.title)}</div>
 <div class="text-[12px] text-[var(--ink-2)] mt-0.5">${historyTimeLabel(item)} · ${escapeText(item.status)}</div>
 </div>
 <div class="flex items-center gap-2 shrink-0">
 <span class="text-[14px] font-semibold ${amountColor}">${escapeText(item.amount)}</span>
 <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8A90A0" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
 <polyline points="9 18 15 12 9 6"></polyline>
 </svg>
 </div>
 </button>
 `;
 }).join('');

 const emptyHtml = `
 <div class="py-12 text-center">
 <div class="text-[14px] font-semibold text-[var(--ink-1)]">No transactions yet</div>
 <div class="mt-1 text-[12px] text-[var(--ink-2)]">Sweeps and transfers will appear here.</div>
 </div>`;

 body.innerHTML = `
 <div class="flex flex-col">
 <div class="sticky top-0 z-10 bg-[var(--card)] pb-2.5 flex items-center justify-between">
 <span class="w-[34px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Activity</h3>
 <button
 onclick="closeSheet()"
 aria-label="Close Activity"
 class="w-[34px] h-[34px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale focus:outline-none"
 >
 <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>
 <div class="mt-1">${itemsHtml || emptyHtml}</div>
 </div>
 `;
 }

 function openTxReceipt(index) {
 const tx = walletState.history[index];
 if (!tx) return;
 const body = document.getElementById('sheetBody');
 const shortHash = tx.txHash
 ? escapeText(`${String(tx.txHash).slice(0, 6)}...${String(tx.txHash).slice(-6)}`)
 : '5xK9vN...8nV5kP';
 const counterpartyLabel = tx.type === 'receive' ? 'From' : 'To';
 const isNegative = String(tx.amount).trim().startsWith('-');
 const amountColor = isNegative ? 'text-[var(--ink-1)]' : 'text-emerald-600';

 body.innerHTML = `
 <div class="flex flex-col">
 <div class="sticky top-0 z-10 bg-[var(--card)] pb-2 flex items-center justify-between">
 <button
 onclick="renderHistoryList()"
 aria-label="Back to Activity"
 class="w-[34px] h-[34px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale focus:outline-none"
 >
 <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
 <polyline points="15 18 9 12 15 6"></polyline>
 </svg>
 </button>
 <h3 class="text-[17px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Receipt</h3>
 <button
 onclick="closeSheet()"
 aria-label="Close Receipt"
 class="w-[34px] h-[34px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale focus:outline-none"
 >
 <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <div class="mt-2 text-center">
 <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/12 text-emerald-700 text-[12px] font-semibold">
 <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
 ${escapeText(tx.status || 'Done')}
 </span>
 <div class="mt-2.5 text-[28px] font-semibold tracking-[-0.03em] ${amountColor}">
 ${escapeText(tx.amount)}
 </div>
 <div class="mt-0.5 text-[13.5px] font-medium text-[var(--ink-2)]">
 ${escapeText(tx.usdValue || '$0.00')} USD
 </div>
 </div>

 <div class="mt-4 bg-[var(--surface-2)] rounded-[24px] p-4 flex flex-col gap-3 text-[13.5px]">
 <div class="flex items-center justify-between">
 <span class="text-[var(--ink-2)] font-medium">${counterpartyLabel}</span>
 <span class="text-[var(--ink-1)] font-semibold truncate max-w-[190px]">${escapeText(tx.counterparty || 'alex.sol')}</span>
 </div>
 <div class="flex items-center justify-between">
 <span class="text-[var(--ink-2)] font-medium">Time</span>
 <span class="text-[var(--ink-1)] font-semibold">${historyTimeLabel(tx)}</span>
 </div>
 <div class="flex items-center justify-between">
 <span class="text-[var(--ink-2)] font-medium">Fee</span>
 <span class="text-[var(--ink-1)] font-semibold">${escapeText(tx.fee || 'Auto')}</span>
 </div>
 <div class="flex items-center justify-between pt-2 border-t border-[var(--hairline)]">
 <span class="text-[var(--ink-2)] font-medium">Tx Hash</span>
 <div class="flex items-center gap-2">
 <span class="text-[var(--ink-1)] font-semibold font-mono text-[12.5px]">${shortHash}</span>
 <button
 onclick="copyReceiptHash(${index})"
 class="px-2.5 py-1 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[11.5px] font-semibold text-[var(--ink-1)] tap-scale"
 >
 Copy
 </button>
 </div>
 </div>
 </div>

 <a
 href="${escapeText(safeExplorerUrl(tx.explorerUrl))}"
 target="_blank"
 rel="noopener noreferrer"
 class="mt-4 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[14.5px] font-medium flex items-center justify-center gap-2 shadow-[0_10px_24px_rgba(11,11,12,0.14)] tap-scale"
 >
 <span>View on Explorer</span>
 <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
 <line x1="3.5" y1="12.5" x2="12.5" y2="3.5"></line>
 <polyline points="5.5 3.5 12.5 3.5 12.5 10.5"></polyline>
 </svg>
 </a>
 </div>
 `;
 }

 function copyReceiptHash(index) {
 const tx = walletState.history[index];
 if (!tx) return;
 copyTextValue(tx.txHash || '', 'Hash copied');
 }

 /**
 * Paints the Receive QR from the address in the sheet, black on white because
 * an inverted code fails on some scanners. The address below it stays the
 * reliable path.
 */
function paintReceiveQr() {
 const canvas = document.getElementById('receiveQr');
 const address = walletState.fullAddress;
 if (!canvas) return;
 const qr = window.vantaQRCode;
 try {
 if (!qr?.toCanvas || !address) throw new Error('No QR renderer');
 Promise.resolve(qr.toCanvas(canvas, address, {
 width: 312,
 margin: 1,
 errorCorrectionLevel: 'M',
 color: { dark: '#000000', light: '#FFFFFF' },
 })).then(() => {
 // qrcode writes its pixel width onto the element; the plate owns layout.
 if (!canvas.isConnected) return;
 canvas.style.width = '100%';
 canvas.style.height = '100%';
 }).catch(() => {
 if (canvas.isConnected) canvas.replaceWith(receiveQrFallback());
 });
 } catch {
 canvas.replaceWith(receiveQrFallback());
 }
}

function receiveQrFallback() {
 const note = document.createElement('p');
 note.className = 'text-[12px] text-[var(--ink-2)] text-center px-2';
 note.textContent = 'The QR is unavailable. Copy the address below.';
 return note;
}

function openSheet(type, extraData = {}) {
 const backdrop = document.getElementById('sheetBackdrop');
 const body = document.getElementById('sheetBody');
 body.scrollTop = 0;

 if (type === 'claimVanta') {
 paintClaimVantaSheet();
 } else if (type === 'editAvatar') {
 paintAvatarEditorSheet();
 } else if (type === 'receive') {
 const claimedHandle = getClaimedHandle();
 const shareUrl = `https://vanta.app/${walletState.fullAddress}`;
 body.innerHTML = `
 <div>
 <div class="flex items-center justify-between mb-3">
 <span class="w-[32px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Receive</h3>
 <button onclick="closeSheet()" aria-label="Close Receive" class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <div class="bg-[var(--surface-2)] border border-[var(--hairline)] rounded-[28px] p-5 flex flex-col items-center">
 <div class="flex items-center justify-center" style="width:180px;height:180px;padding:12px;border-radius:22px;background:#FFFFFF;box-shadow:0 1px 2px rgba(0,0,0,0.06)">
 <canvas id="receiveQr" width="352" height="352" role="img" aria-label="QR code for your wallet address" style="width:100%;height:100%;display:block"></canvas>
 </div>

 <div class="mt-4 w-full divide-y divide-[var(--hairline)]">
 ${claimedHandle ? `
 <div class="py-2.5 flex items-center justify-between gap-3">
 <div class="min-w-0">
 <div class="text-[11px] font-medium text-[var(--ink-2)]">.vanta name</div>
 <div class="text-[14px] font-semibold text-[var(--accent-text)] truncate">${escapeText(claimedHandle)}</div>
 </div>
 <button onclick="copyTextValue(this.dataset.copy, '.vanta name copied')" data-copy="${escapeText(claimedHandle)}" class="h-[34px] px-3.5 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[12px] font-semibold text-[var(--ink-1)] shrink-0 tap-scale">
 Copy
 </button>
 </div>
 ` : ''}

 <div class="py-2.5 flex items-center justify-between gap-3">
 <div class="min-w-0">
 <div class="text-[11px] font-medium text-[var(--ink-2)]">Address</div>
 <div class="text-[13px] font-semibold font-mono text-[var(--ink-1)] truncate">${walletState.fullAddress}</div>
 </div>
 <button onclick="copyTextValue('${walletState.fullAddress}', 'Address copied')" class="h-[34px] px-3.5 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[12px] font-semibold text-[var(--ink-1)] shrink-0 tap-scale">
 Copy
 </button>
 </div>

 <div class="pt-2.5 flex items-center justify-between gap-3">
 <div class="min-w-0">
 <div class="text-[11px] font-medium text-[var(--ink-2)]">Share link</div>
 <div class="text-[12.5px] font-medium text-[var(--ink-1)] truncate">${shareUrl}</div>
 </div>
 <button onclick="shareOrCopyUrl('${shareUrl}')" class="h-[34px] px-3.5 rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[12px] font-semibold shrink-0 tap-scale">
 Share
 </button>
 </div>
 </div>
 </div>

 </div>
 `;
 paintReceiveQr();
 } else if (type === 'send') {
   if (extraData.token) walletState.lazySend.token = extraData.token;
   walletState.lazySend.pickerOpen = false;
   // A new sheet resolves from scratch: a lookup from the last open must never
   // answer for a recipient the user is no longer looking at.
   scheduleSendLookup(walletState.lazySend.recipient);
   renderLazySendSheet();
 } else if (type === 'quickActions') {
 body.innerHTML = `
 <div>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center">Quick Actions</h3>
 <div class="mt-4 grid grid-cols-2 gap-3">
 <button onclick="closeSheet(); switchTab('Swap');" class="p-4 rounded-[24px] bg-[var(--surface-2)] text-left tap-scale">
 <div class="w-10 h-10 rounded-full holo-orb flex items-center justify-center mb-2.5 font-bold text-[var(--ink-1)]">⇅</div>
 <div class="text-[14.5px] font-semibold text-[var(--ink-1)]">Swap</div>
 <div class="text-[12px] text-[var(--ink-2)]">Instant</div>
 </button>
 <button onclick="closeSheet(); openPotsList();" class="p-4 rounded-[24px] bg-[var(--surface-2)] text-left tap-scale">
              <div class="w-10 h-10 rounded-full bg-[var(--solid)] text-[var(--on-solid)] flex items-center justify-center mb-2.5 font-bold">+</div>
              <div class="text-[14.5px] font-semibold text-[var(--ink-1)]">Pots</div>
              <div class="text-[12px] text-[var(--ink-2)]">Group gifts</div>
 </button>
 </div>
 </div>
 `;
 } else if (type === 'history') {
 renderHistoryList();
 } else if (type === 'walletSwitcher') {
 // One keypair per install, so the switcher lists only the active account.
 // The extra rows here were design mock data: unreachable addresses with
 // invented balances that nothing could spend from.
 const activeClaimed = getClaimedHandle();
 const balanceLabel = document.getElementById('portfolioBalance')?.textContent.trim() || '0.00';
        const wallets = [
          { addr: walletState.address, full: walletState.fullAddress, bal: `${balanceLabel} USD` }
        ];

 const topIdentityCard = activeClaimed
 ? `
 <div class="mb-3 p-3.5 rounded-[22px] bg-[var(--surface-2)] border border-[var(--hairline)]">
 <div class="flex items-center justify-between gap-2">
 <div class="min-w-0">
 <div class="flex items-center gap-2">
 <span class="text-[15px] font-semibold text-[var(--ink-1)] truncate">${escapeText(activeClaimed)}</span>
 <span class="px-2 py-0.5 rounded-full vanta-claimed-pill text-[10px] font-bold tracking-[0.05em] text-[var(--accent-text)]">CLAIMED</span>
 </div>
 <div class="text-[12px] text-[var(--ink-2)] mt-0.5">${walletState.address}</div>
 </div>
 <span class="w-7 h-7 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
 <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
 <polyline points="20 6 9 17 4 12"></polyline>
 </svg>
 </span>
 </div>
 <div class="mt-3 grid grid-cols-2 gap-2">
 <button onclick="copyTextValue(this.dataset.copy, 'Handle copied')" data-copy="${escapeText(activeClaimed)}" class="h-[38px] rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[12.5px] font-semibold text-[var(--ink-1)] flex items-center justify-center gap-1.5 tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
 <rect x="9" y="9" width="13" height="13" rx="2"></rect>
 <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
 </svg>
 Copy handle
 </button>
 <button onclick="copyTextValue('${walletState.fullAddress}', 'Address copied')" class="h-[38px] rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[12.5px] font-semibold text-[var(--ink-1)] flex items-center justify-center gap-1.5 tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
 <rect x="9" y="9" width="13" height="13" rx="2"></rect>
 <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
 </svg>
 Copy address
 </button>
 </div>
 </div>
 `
 : `
 <button onclick="openClaimSheet()" class="mb-3 w-full p-3.5 rounded-[22px] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] vanta-claim-banner flex items-center justify-between gap-3 text-left tap-scale">
 <div class="flex items-center gap-3 min-w-0">
 <span class="w-10 h-10 rounded-full bg-[var(--accent-wash)] text-[var(--accent-text)] flex items-center justify-center shrink-0 font-bold text-[15px]">
 .v
 </span>
 <div class="min-w-0">
 <div class="text-[14.5px] font-semibold text-[var(--ink-1)]">Claim your .vanta name</div>
 <div class="text-[11.5px] text-[var(--ink-2)] leading-snug mt-0.5">so people can send to you instead of a 44-character key</div>
 </div>
 </div>
 <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent-text)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" class="shrink-0">
 <polyline points="9 18 15 12 9 6"></polyline>
 </svg>
 </button>
 `;

 body.innerHTML = `
 <div>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center mb-3">Wallets</h3>
 ${topIdentityCard}
 <div class="flex flex-col gap-2.5">
 ${wallets.map(w => {
 const claimedHandle = activeClaimed;
 const primaryLabel = claimedHandle || w.addr;
 const isActive = w.full === walletState.fullAddress;
 return `
 <button onclick="selectWalletAccount('${w.addr}', '${w.full}')" class="w-full p-3.5 rounded-[22px] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] flex items-center justify-between tap-scale ${isActive ? 'ring-1 ring-inset ring-[var(--accent-text)]' : ''}">
 <div class="text-left min-w-0 pr-2">
 <div class="flex items-center gap-1.5">
 <span class="text-[14.5px] font-semibold text-[var(--ink-1)] truncate">${escapeText(primaryLabel)}</span>
 ${claimedHandle ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>' : ''}
 </div>
 <div class="text-[12px] text-[var(--ink-2)]">${w.addr}</div>
 </div>
 <span class="text-[14px] font-semibold text-[var(--ink-1)] shrink-0">${w.bal}</span>
 </button>
 `;
 }).join('')}
 </div>
 </div>
 `;
 } else if (type === 'profile') {
 const claimedHandle = getClaimedHandle();
 const displayIdentity = claimedHandle || shortAddrFor(walletState.fullAddress);
 const monthly = getMonthlySummaryStats();
 body.innerHTML = `
 <div>
 <div class="flex items-center justify-between mb-3">
 <span class="w-[32px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Profile</h3>
 <button onclick="closeSheet()" aria-label="Close Profile" class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <div class="flex items-center justify-between gap-3 p-3.5 rounded-[22px] bg-[var(--surface-2)] border border-[var(--hairline)]">
 <div class="flex items-center gap-3 min-w-0">
 <div id="profileSheetAvatar" class="w-[48px] h-[48px] rounded-full overflow-hidden bg-[var(--chip)] ring-1 ring-[var(--ring-faint)] shrink-0">
 ${buildAvatarInnerHtml(currentAvatar(), 48)}
 </div>
 <div class="min-w-0">
 <div class="text-[15px] font-semibold text-[var(--ink-1)] truncate">${escapeText(displayIdentity)}</div>
 <div class="text-[12px] font-mono text-[var(--ink-2)] truncate">${shortAddrFor(walletState.fullAddress)}</div>
 </div>
 </div>
 <button onclick="openAvatarEditor()" class="h-[34px] px-3.5 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[12px] font-semibold text-[var(--ink-1)] shrink-0 tap-scale">
 Edit photo
 </button>
 </div>

 <div class="mt-3.5 p-4 rounded-[24px] bg-[var(--surface-2)] border border-[var(--hairline)]">
 <div class="text-[12px] font-semibold text-[var(--ink-2)] tracking-[-0.01em] mb-3">This month</div>
 <div class="grid grid-cols-3 gap-2">
 <div class="p-3 rounded-[18px] bg-[var(--card)] border border-[var(--hairline-soft)]">
 <div class="text-[11px] font-medium text-[var(--ink-2)]">Money in</div>
 <div class="mt-1 text-[15px] font-semibold text-emerald-500 tracking-[-0.02em] truncate">$${monthly.moneyIn}</div>
 </div>
 <div class="p-3 rounded-[18px] bg-[var(--card)] border border-[var(--hairline-soft)]">
 <div class="text-[11px] font-medium text-[var(--ink-2)]">Money out</div>
 <div class="mt-1 text-[15px] font-semibold text-[var(--ink-1)] tracking-[-0.02em] truncate">$${monthly.moneyOut}</div>
 </div>
 <div class="p-3 rounded-[18px] bg-[var(--card)] border border-[var(--hairline-soft)]">
 <div class="text-[11px] font-medium text-[var(--ink-2)]">People paid</div>
 <div class="mt-1 text-[15px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">${monthly.peoplePaid}</div>
 </div>
 </div>
 </div>
 </div>
 `;
 }

 backdrop.classList.add('open');
 }

 // =========================================================================
 // SINGLE-SCREEN LAZY SEND DRAWER (JUPITER-STYLE INLINE TOKEN + PICKER)
 // =========================================================================
 function formatRecipientLabel(c) {
 if (c.handle && c.handle.trim()) return c.handle.trim();
 const addr = (c.address || '').trim();
 if (addr.length <= 13) return addr;
 return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
 }

 function getRecipientValue(c) {
 return (c.handle && c.handle.trim()) ? c.handle.trim() : (c.address || '').trim();
 }

 /**
 * Record a completed send. `address` is the key that was actually paid: for a
 * handle that is the address it resolved to, never a fabricated one.
 */
 function upsertRecentContact(rawRecipient, amt, sym, address) {
 const clean = (rawRecipient || '').trim();
 const paidTo = (address || '').trim();
 if (!clean || !paidTo) return;
 const isNamed = clean.toLowerCase().endsWith('.vanta');
 const existingIdx = walletState.recentContacts.findIndex(
 c => getRecipientValue(c).toLowerCase() === clean.toLowerCase() || (c.address && c.address.toLowerCase() === paidTo.toLowerCase())
 );

 const palette = [
 { color: '#E0E7FF', text: '#3730A3' },
 { color: '#DCFCE7', text: '#166534' },
 { color: '#FCE7F3', text: '#9D174D' },
 { color: '#FEF3C7', text: '#92400E' },
 { color: '#E0F2FE', text: '#075985' }
 ];
 const badgeText = clean.startsWith('0x')
 ? clean.slice(2, 4).toUpperCase()
 : clean.replace(/^@/, '').slice(0, 2).toUpperCase();

 const lastSent = `${amt.toLocaleString('en-US')} ${sym} · Just now`;
 if (existingIdx !== -1) {
 const [existing] = walletState.recentContacts.splice(existingIdx, 1);
 existing.lastSent = lastSent;
 existing.address = paidTo;
 walletState.recentContacts.unshift(existing);
 } else {
 const swatch = palette[walletState.recentContacts.length % palette.length];
 walletState.recentContacts.unshift({
 handle: isNamed ? clean.toLowerCase() : '',
 address: paidTo,
 lastSent,
 color: swatch.color,
 text: swatch.text,
 initials: badgeText || 'TX'
 });
 if (walletState.recentContacts.length > RECENT_CONTACTS_MAX) walletState.recentContacts.pop();
 }
 saveRecentContacts();
 }

 function updateRecentSuggestions(query = '') {
 const box = document.getElementById('recentSuggestionsBox');
 if (!box) return;
 const q = (query || '').trim().toLowerCase();
 const matches = walletState.recentContacts.filter(c => {
 const label = formatRecipientLabel(c).toLowerCase();
 const fullVal = getRecipientValue(c).toLowerCase();
 const addr = (c.address || '').toLowerCase();
 if (!q) return true;
 return (label.includes(q) || fullVal.includes(q) || addr.includes(q)) && fullVal !== q && label !== q;
 }).slice(0, 3);

 if (matches.length === 0) {
 box.classList.add('hidden');
 box.innerHTML = '';
 return;
 }

 box.innerHTML = matches.map(c => {
 const val = getRecipientValue(c);
 const label = formatRecipientLabel(c);
 const subAddr = c.handle && c.address ? `${c.address.slice(0, 5)}...${c.address.slice(-4)} · ` : '';
 return `
 <button
 type="button"
 data-recipient="${escapeText(val)}" onmousedown="selectLazyRecipient(this.dataset.recipient)"                class="w-full px-3 py-2 rounded-[14px] hover:bg-[var(--surface-2)] flex items-center justify-between gap-2 text-left transition-colors tap-scale"
 >
 <div class="flex items-center gap-2.5 min-w-0">
 <span class="w-6 h-6 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0" style="background:${c.color}; color:${c.text};">
 ${c.initials}
 </span>
 <div class="min-w-0">
 <div class="text-[13px] font-semibold text-[var(--ink-1)] truncate ${!c.handle ? 'font-mono' : ''}">${escapeText(label)}</div>
 <div class="text-[11px] text-[var(--ink-2)] truncate">${subAddr}${c.lastSent || 'Recent'}</div>
 </div>
 </div>
 <span class="text-[11px] font-semibold text-[var(--ink-2)] shrink-0">Use</span>
 </button>
 `;
 }).join('');
 box.classList.remove('hidden');
 }

 function hideRecentSuggestionsDelayed() {
 setTimeout(() => {
 const box = document.getElementById('recentSuggestionsBox');
 if (box) box.classList.add('hidden');
 }, 140);
 }

 function toggleSendTokenPicker(openState) {
 walletState.lazySend.pickerOpen = openState;
 renderLazySendSheet();
 }

 function pickLazySendToken(sym) {
 walletState.lazySend.token = sym;  const bal = walletState.tokens[sym].balance;
  // Start empty: a prefilled amount that does not exist reads as a real balance.
  walletState.lazySend.amount = bal > 0 ? +(bal * 0.25).toFixed(2) : 0;
 walletState.lazySend.pickerOpen = false;
 renderLazySendSheet();
 }

 function renderLazySendSheet() {
 const body = document.getElementById('sheetBody');
 const selToken = walletState.tokens[walletState.lazySend.token];

 if (walletState.lazySend.pickerOpen) {
 const tokenKeys = Object.keys(walletState.tokens);
 body.innerHTML = `
 <div class="flex flex-col">
 <div class="flex items-center justify-between mb-3">
 <button
 onclick="toggleSendTokenPicker(false)"
 aria-label="Back to Send"
 class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale focus:outline-none"
 >
 <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
 <polyline points="15 18 9 12 15 6"></polyline>
 </svg>
 </button>
 <h3 class="text-[17px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Select Asset</h3>
 <button
 onclick="closeSheet()"
 aria-label="Close"
 class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale focus:outline-none"
 >
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <div class="flex flex-col gap-2">
 ${tokenKeys.map(key => {
 const t = walletState.tokens[key];
 const isSelected = walletState.lazySend.token === key;
 const usdVal = (t.balance * t.usdRate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 return `
 <button
 onclick="pickLazySendToken('${key}')"
 class="w-full p-3.5 rounded-[22px] flex items-center justify-between transition-colors tap-scale ${
 isSelected ? 'bg-[var(--surface-3)] ring-1 ring-inset ring-[var(--ring-faint)]' : 'bg-[var(--surface-2-hi)] hover:bg-[var(--surface-3)]'
 }"
 >
 <div class="flex items-center gap-3.5">
 <div class="w-[44px] h-[44px] rounded-full flex items-center justify-center shrink-0 ${t.bg === 'holo-orb' ? 'holo-orb' : ''}" style="background-color:${t.bg === 'holo-orb' ? '' : t.bg}">
 ${t.iconHtml}
 </div>
 <div class="text-left">
 <div class="text-[15.5px] font-semibold text-[var(--ink-1)]">${t.name}</div>
 <div class="text-[12.5px] text-[var(--ink-2)]">${t.balance.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${t.symbol}</div>
 </div>
 </div>
 <div class="text-right">
 <div class="text-[14.5px] font-semibold text-[var(--ink-1)]">$${usdVal}</div>
 <div class="text-[11.5px] text-[var(--ink-2)]">USD</div>
 </div>
 </button>
 `;
 }).join('')}
 </div>
 </div>
 `;
 return;
 }

 const amt = walletState.lazySend.amount;
 const usdEq = (amt * selToken.usdRate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 const balFormatted = selToken.balance.toLocaleString('en-US', { maximumFractionDigits: 4 });

 const contactChipsHtml = walletState.recentContacts.slice(0, 5).map(c => {
 const val = getRecipientValue(c);
 const label = formatRecipientLabel(c);
 const isSelected = walletState.lazySend.recipient.trim().toLowerCase() === val.toLowerCase();
 return `
 <button
 data-recipient="${escapeText(val)}" onclick="selectLazyRecipient(this.dataset.recipient)"
 class="flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-all tap-scale shrink-0 ${
 isSelected
 ? 'bg-[var(--solid)] text-[var(--on-solid)]'
 : 'bg-[var(--card)] text-[var(--ink-1)] hover:bg-[var(--surface-hover)]'
 }"
 >
 <span class="w-4 h-4 rounded-full text-[8.5px] font-bold flex items-center justify-center" style="background:${c.color}; color:${c.text};">
 ${c.initials}
 </span>
 <span class="text-[11.5px] font-medium ${!c.handle ? 'font-mono' : ''}">${escapeText(label)}</span>
 </button>
 `;
 }).join('');

 body.innerHTML = `
 <div class="flex flex-col">
 <div class="flex items-center justify-between">
 <span class="w-[32px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Send</h3>
 <button
 onclick="closeSheet()"
 aria-label="Close Send"
 class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale focus:outline-none"
 >
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <div class="mt-3.5 bg-[var(--surface-2)] rounded-[24px] p-3.5 flex flex-col">
 <div class="flex items-center justify-between gap-2">
 <input
 id="lazyRecipientInput"
 type="text"
 value="${escapeText(walletState.lazySend.recipient)}"
 onfocus="updateRecentSuggestions(this.value)"
 onblur="hideRecentSuggestionsDelayed()"
 oninput="onLazyRecipientInput(this.value)"
 placeholder="To: address or name.vanta"
 class="w-full bg-transparent text-[14.5px] font-medium text-[var(--ink-1)] outline-none"
 />
 <button
 onclick="lazyPasteAddress()"
 class="h-[30px] px-3 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[11.5px] font-semibold text-[var(--ink-1)] tap-scale shrink-0"
 >
 Paste
 </button>
 </div>
 <div id="recipientLastSentBadge" class="mt-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-2)] hidden"></div>
 <div id="sendHandleResolve" role="status" aria-live="polite" class="mt-1.5 hidden"></div>
 <div id="sendRouteHint" role="status" aria-live="polite" class="mt-1.5 hidden"></div>
 <div id="recentSuggestionsBox" class="hidden mt-2 pt-2 border-t border-[var(--hairline)] flex flex-col gap-1"></div>

 ${contactChipsHtml ? `
 <div class="mt-2.5 pt-2.5 border-t border-[var(--hairline)] flex items-center gap-2">
 <span class="text-[11px] font-semibold text-[var(--ink-2)] shrink-0">Recent</span>
 <div class="flex items-center gap-1.5 overflow-x-auto" style="scrollbar-width:none;">
 ${contactChipsHtml}
 </div>
 </div>` : ''}
 </div>

 <div class="mt-2.5 bg-[var(--surface-2)] rounded-[24px] p-4">
 <div class="flex items-center justify-between gap-2">
 <button
 onclick="toggleSendTokenPicker(true)"
 class="flex items-center gap-2 bg-[var(--card)] pl-1.5 pr-3 py-1.5 rounded-full border border-[var(--hairline)] shadow-[0_2px_8px_rgba(15,23,42,0.03)] tap-scale shrink-0"
 >
 <div class="w-[30px] h-[30px] rounded-full flex items-center justify-center shrink-0 overflow-hidden ${selToken.bg === 'holo-orb' ? 'holo-orb' : ''}" style="background-color:${selToken.bg === 'holo-orb' ? '' : selToken.bg}">
 <div class="scale-[0.72] flex items-center justify-center">${selToken.iconHtml}</div>
 </div>
 <span class="text-[14.5px] font-semibold text-[var(--ink-1)]">${selToken.symbol}</span>
 <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--ink-1)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
 <polyline points="6 9 12 15 18 9"></polyline>
 </svg>
 </button>

 <div class="flex items-center gap-1 text-[12.5px]">
 <span class="font-medium text-[var(--ink-2)]">Balance:</span>
 <span class="font-semibold text-[var(--ink-1)]">${balFormatted}</span>
 <span class="font-normal text-[var(--ink-2)]">${selToken.symbol}</span>
 </div>
 </div>

 <div class="mt-3.5 flex items-center justify-between gap-2">
 <input
 id="lazyAmountInput"
 type="number"
 step="any"
 value="${amt}"
 oninput="updateLazyAmount(this.value)"
 class="w-full bg-transparent text-[34px] font-semibold text-[var(--ink-1)] tracking-[-0.03em] outline-none leading-none min-w-0"
 />
 <div class="flex items-center gap-1 shrink-0">
 <button onclick="setLazyPercent(0.25)" class="px-2.5 py-1 rounded-full bg-[var(--card)] text-[11px] font-semibold text-[var(--ink-1)] border border-[var(--hairline)] tap-scale">25%</button>
 <button onclick="setLazyPercent(0.50)" class="px-2.5 py-1 rounded-full bg-[var(--card)] text-[11px] font-semibold text-[var(--ink-1)] border border-[var(--hairline)] tap-scale">50%</button>
 <button onclick="setLazyPercent(1.0)" class="px-2.5 py-1 rounded-full bg-[var(--solid)] text-[11px] font-semibold text-[var(--on-solid)] tap-scale">Max</button>
 </div>
 </div>

 <div class="mt-2 flex items-center justify-between text-[12px] font-medium text-[var(--ink-2)]">
 <span id="lazyUsdDisplay">≈ $${usdEq} USD</span>
 <span>Fee: Auto</span>
 </div>
 </div>

 <div class="mt-4">
 <div
 id="sendSlideTrack"
 onclick="handleSendTrackTap(event)"
 class="relative w-full h-[64px] rounded-full bg-[var(--solid)] p-[6px] flex items-center justify-center overflow-hidden shadow-[0_10px_24px_rgba(11,11,12,0.16)] cursor-pointer"
 >
 <span id="sendSlideLabel" class="text-[var(--on-solid)] text-[15px] font-medium tracking-[-0.01em] pointer-events-none transition-opacity duration-150">
 Slide to send
 </span>

 <div id="sendSlideChevrons" class="absolute right-[22px] flex items-center gap-[2px] pointer-events-none transition-opacity duration-150">
 <svg width="9" height="14" viewBox="0 0 9 14" fill="none" class="chev-1">
 <path d="M1.5 1.5L7 7L1.5 12.5" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
 </svg>
 <svg width="9" height="14" viewBox="0 0 9 14" fill="none" class="chev-2">
 <path d="M1.5 1.5L7 7L1.5 12.5" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
 </svg>
 <svg width="9" height="14" viewBox="0 0 9 14" fill="none" class="chev-3">
 <path d="M1.5 1.5L7 7L1.5 12.5" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
 </svg>
 </div>

 <div
 id="sendSlideThumb"
 role="slider"
 aria-label="Slide to Send"
 class="absolute left-[6px] top-[6px] w-[52px] h-[52px] rounded-full holo-orb flex items-center justify-center cursor-grab active:cursor-grabbing z-10 touch-none"
 >
 <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="var(--ink-1)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
 <line x1="3.5" y1="12.5" x2="12.5" y2="3.5"></line>
 <polyline points="5.5 3.5 12.5 3.5 12.5 10.5"></polyline>
 </svg>
 </div>
 </div>
 </div>
 </div>
 `;

 bindSendSliderMechanics();
 refreshRecipientLastSentBadge();
 paintSendLookup();
 paintSendRouteHint();
 }

 // A `.vanta` recipient is a lookup, not a key. The registry returns the owner
 // address (X, the shielded identity) and nothing is paid until it resolves, so
 // a typo can never land in someone else's wallet.
 const SEND_LOOKUP_DELAY_MS = 350;
 let sendLookup = { input: '', state: 'idle', address: '', error: '' };
 let sendLookupTimer = null;

 function onLazyRecipientInput(value) {
 walletState.lazySend.recipient = value;
 updateRecentSuggestions(value);
 refreshRecipientLastSentBadge();
 paintSendRouteHint();
 scheduleSendLookup(value);
 }

 /**
  * A pasted Solana address has no shielded record to look up, so the money
  * leaves the pool to reach it. One chip says so before the slide, in the same
  * slot the handle resolver uses. The payer is still the pool either way.
  */
 function paintSendRouteHint() {
 const el = document.getElementById('sendRouteHint');
 if (!el) return;
 const typed = (walletState.lazySend.recipient || '').trim();
 const isAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(typed);
 if (!isAddress) {
 el.className = 'mt-1.5 hidden';
 el.textContent = '';
 return;
 }
 el.className = 'mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[11.5px] font-medium text-[var(--ink-2)]';
 el.textContent = 'Public withdrawal';
 }

 function scheduleSendLookup(raw) {
 const names = window.vantaNames;
 const typed = String(raw || '').trim();
 if (sendLookupTimer) {
 clearTimeout(sendLookupTimer);
 sendLookupTimer = null;
 }
 if (!names || !names.looksLikeVantaName(typed)) {
 sendLookup = { input: '', state: 'idle', address: '', error: '' };
 paintSendLookup();
 return;
 }

 sendLookup = { input: typed, state: 'pending', address: '', error: '' };
 paintSendLookup();
 sendLookupTimer = setTimeout(async () => {
 const result = await names.resolveVantaName(typed);
 // The field moved on while the registry answered.
 if (sendLookup.input !== typed) return;
 sendLookup = result.found
 ? { input: typed, state: 'ok', address: result.address, error: '' }
 : { input: typed, state: 'missing', address: '', error: result.error || 'That handle does not exist' };
 paintSendLookup();
 }, SEND_LOOKUP_DELAY_MS);
 }

 function paintSendLookup() {
 const el = document.getElementById('sendHandleResolve');
 if (!el) return;
 const { input, state, address, error } = sendLookup;
 if (!input || state === 'idle') {
 el.className = 'mt-1.5 hidden';
 el.innerHTML = '';
 return;
 }

 const shell = 'mt-1.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-[14px] border text-[11.5px] font-medium';
 if (state === 'ok') {
 el.className = `${shell} bg-emerald-500/10 border-emerald-500/30 text-emerald-600`;
 el.innerHTML = `<span class="w-3.5 h-3.5 shrink-0">✓</span><span class="truncate">${escapeText(input)} resolves to ${escapeText(shortAddrFor(address))}</span>`;
 return;
 }
 if (state === 'pending') {
 el.className = `${shell} bg-[var(--surface-3)] border-[var(--hairline)] text-[var(--ink-2)]`;
 el.innerHTML = `<span class="w-3 h-3 rounded-full border-2 border-current border-t-transparent claim-spinner shrink-0"></span><span>Checking ${escapeText(input)}…</span>`;
 return;
 }
 el.className = `${shell} bg-rose-500/10 border-rose-500/30 text-rose-500`;
 el.innerHTML = `<span>${escapeText(error || 'That handle does not exist')}</span>`;
 }

 /**
 * What may actually be sent: a confirmed address, never the handle as typed.
 * Returns { ok, address, label, error }.
 */
 function resolveSendRecipient() {
 const typed = (walletState.lazySend.recipient || '').trim();
 if (!typed) return { ok: false, error: 'Paste a recipient address first' };

 const names = window.vantaNames;
 if (names && names.looksLikeVantaName(typed)) {
 if (sendLookup.input !== typed || sendLookup.state === 'pending') {
 return { ok: false, error: 'Checking that handle…' };
 }
 if (sendLookup.state !== 'ok') {
 return { ok: false, error: sendLookup.error || 'That .vanta handle does not exist' };
 }
 return { ok: true, address: sendLookup.address, label: typed.toLowerCase() };
 }
 // The registry module failed to load: a handle cannot be checked, so say that
 // instead of blaming the address format.
 if (!names && typed.toLowerCase().endsWith('.vanta')) {
 return { ok: false, error: 'The handle registry is unavailable' };
 }

 if (typed.length < 32 || typed.length > 44) {
 return { ok: false, error: "That doesn't look like a Solana address" };
 }
 return { ok: true, address: typed, label: typed };
 }

 function refreshRecipientLastSentBadge() {
 const badge = document.getElementById('recipientLastSentBadge');
 if (!badge) return;
 const q = (walletState.lazySend.recipient || '').trim().toLowerCase();
 if (!q) {
 badge.classList.add('hidden');
 badge.innerHTML = '';
 return;
 }

 const match = walletState.recentContacts.find(c => {
 const val = getRecipientValue(c).toLowerCase();
 const label = formatRecipientLabel(c).toLowerCase();
 const addr = (c.address || '').toLowerCase();
 return val === q || label === q || addr === q;
 });

 if (!match || !match.lastSent) {
 badge.classList.add('hidden');
 badge.innerHTML = '';
 return;
 }

 badge.innerHTML = `
 <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>
 <span>Last sent ${match.lastSent}</span>
 `;
 badge.classList.remove('hidden');
 }

 function selectLazyRecipient(recipientVal) {
 walletState.lazySend.recipient = recipientVal;
 scheduleSendLookup(recipientVal);
 renderLazySendSheet();
 }

 async function lazyPasteAddress() {
 let pasted = '';
 try {
 pasted = (await navigator.clipboard.readText()).trim();
 } catch (e) {
 // Reading the clipboard needs a permission or a user gesture the WebView may
 // withhold. Saying so beats pasting something that is not there.
 showToast('Clipboard is blocked here');
 return;
 }
 if (!pasted) {
 showToast('Clipboard is empty');
 return;
 }
 walletState.lazySend.recipient = pasted;
 scheduleSendLookup(pasted);
 renderLazySendSheet();
 showToast('Pasted');
 }

 function updateLazyAmount(val) {
 const num = Math.max(0, parseFloat(val) || 0);
 walletState.lazySend.amount = num;
 const tok = walletState.tokens[walletState.lazySend.token];
 const usdEq = (num * tok.usdRate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 const usdEl = document.getElementById('lazyUsdDisplay');
 if (usdEl) usdEl.textContent = `≈ $${usdEq} USD`;
 }

 function setLazyPercent(pct) {
 const tok = walletState.tokens[walletState.lazySend.token];
 const calc = +(tok.balance * pct).toFixed(2);
 walletState.lazySend.amount = calc;
 const inp = document.getElementById('lazyAmountInput');
 if (inp) inp.value = calc;
 updateLazyAmount(calc);
 }

 let sendSliderJustDragged = false;
 function bindSendSliderMechanics() {
 const track = document.getElementById('sendSlideTrack');
 const thumb = document.getElementById('sendSlideThumb');
 const label = document.getElementById('sendSlideLabel');
 const chevrons = document.getElementById('sendSlideChevrons');
 if (!track || !thumb) return;

 let dragging = false;
 let startX = 0;
 let currentX = 0;

 function getMax() {
 return track.clientWidth - thumb.clientWidth - 12;
 }

 function onStart(clientX) {
 dragging = true;
 sendSliderJustDragged = false;
 startX = clientX - currentX;
 thumb.style.transition = 'none';
 }

 function onMove(clientX) {
 if (!dragging) return;
 const max = getMax();
 currentX = Math.max(0, Math.min(clientX - startX, max));
 if (currentX > 6) sendSliderJustDragged = true;
 thumb.style.transform = `translateX(${currentX}px)`;
 const progress = currentX / max;
 label.style.opacity = String(Math.max(0.15, 1 - progress * 1.4));
 chevrons.style.opacity = String(Math.max(0, 1 - progress * 1.8));
 }

 function onEnd() {
 if (!dragging) return;
 dragging = false;
 const max = getMax();
 if (currentX >= max * 0.78) {
 thumb.style.transition = 'transform 0.2s ease';
 thumb.style.transform = `translateX(${max}px)`;
 triggerLazySendSequence();
 } else {
 currentX = 0;
 thumb.style.transition = 'transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)';
 thumb.style.transform = 'translateX(0px)';
 label.style.opacity = '1';
 chevrons.style.opacity = '1';
 }
 }

 thumb.addEventListener('mousedown', e => onStart(e.clientX));
 window.addEventListener('mousemove', e => onMove(e.clientX));
 window.addEventListener('mouseup', onEnd);

 thumb.addEventListener('touchstart', e => onStart(e.touches[0].clientX), { passive: true });
 window.addEventListener('touchmove', e => onMove(e.touches[0].clientX), { passive: true });
 window.addEventListener('touchend', onEnd);
 }

 function handleSendTrackTap() {
 if (sendSliderJustDragged) return;
 const track = document.getElementById('sendSlideTrack');
 const thumb = document.getElementById('sendSlideThumb');
 const label = document.getElementById('sendSlideLabel');
 const chevrons = document.getElementById('sendSlideChevrons');
 if (!track || !thumb) return;

 const max = track.clientWidth - thumb.clientWidth - 12;
 thumb.style.transition = 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)';
 thumb.style.transform = `translateX(${max}px)`;
 label.style.opacity = '0';
 chevrons.style.opacity = '0';
 setTimeout(() => triggerLazySendSequence(), 260);
 }

 // =========================================================================
 // 3D LIVING ECLIPSE STAGE FOR SEND CONFIRMATION (SWOOSH -> SPIN -> CHECK)
 // =========================================================================
 const eclipseSendStage = {
   renderer: null,
   scene: null,
   camera: null,
   root: null,
   corona: null,
   outerHalo: null,
   pearls: null,
   leftEye: null,
   rightEye: null,
   phase: 'idle',
   phaseStart: 0,
   burstS: 1.15,
   rafId: null
 };

 function initSendEclipse3D() {
   if (eclipseSendStage.renderer || typeof THREE === 'undefined') return;
   const canvas = document.getElementById('sendEclipseCanvas');
   if (!canvas) return;

   const size = 112;
   const scene = new THREE.Scene();
   const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
   camera.position.set(0, 0.02, 4.3);

   const renderer = new THREE.WebGLRenderer({
     canvas,
     antialias: true,
     alpha: true,
     powerPreference: 'high-performance'
   });
   renderer.setSize(size, size, false);
   // The orb is 112 CSS px. Rendering it at 3x on a phone triples the fragment
   // work for no visible gain at that size, so cap the buffer at 1.5x.
   renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
   renderer.toneMapping = THREE.ACESFilmicToneMapping;
   renderer.toneMappingExposure = 1.25;
   renderer.outputEncoding = THREE.sRGBEncoding;

   // Studio Three-Point Lighting
   const hemi = new THREE.HemisphereLight(0xe4dfff, 0x090812, 1.1);
   scene.add(hemi);

   const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
   keyLight.position.set(-2.4, 3.6, 4.2);
   scene.add(keyLight);

   const violetRim = new THREE.PointLight(0xa79bff, 3.6, 10);
   violetRim.position.set(2.2, 1.6, -1.8);
   scene.add(violetRim);

   const cyanFill = new THREE.PointLight(0x38bdf8, 1.8, 8);
   cyanFill.position.set(-2.0, -1.4, 1.6);
   scene.add(cyanFill);

   // Root Mascot Group
   const root = new THREE.Group();
   scene.add(root);

   // 1. Vantablack Smoked-Obsidian Void Pearl Sphere
   const voidGeo = new THREE.SphereGeometry(0.84, 48, 32);
   const voidMat = new THREE.MeshPhysicalMaterial({
     color: 0x161426,
     emissive: 0x0b0818,
     emissiveIntensity: 0.45,
     roughness: 0.16,
     metalness: 0.35,
     clearcoat: 0.95,
     clearcoatRoughness: 0.1
   });
   const voidSphere = new THREE.Mesh(voidGeo, voidMat);
   root.add(voidSphere);

   // 2. Luminous Violet-Cyan Eclipse Corona Ring
   const coronaGeo = new THREE.TorusGeometry(0.92, 0.056, 20, 64);
   const coronaMat = new THREE.MeshPhysicalMaterial({
     color: 0xd8b4fe,
     emissive: 0x8b7cf6,
     emissiveIntensity: 1.55,
     roughness: 0.14,
     metalness: 0.2,
     transparent: true,
     opacity: 0.98
   });
   const corona = new THREE.Mesh(coronaGeo, coronaMat);
   corona.position.set(0.03, 0.02, -0.12);
   corona.rotation.set(0.14, -0.16, 0.25);
   root.add(corona);

   // 3. Outer Inclined Orbital Halo + 4 Micro-Pearls
   const outerHaloGeo = new THREE.TorusGeometry(1.16, 0.02, 16, 64);
   const outerHaloMat = new THREE.MeshPhysicalMaterial({
     color: 0xa79bff,
     emissive: 0x7c3aed,
     emissiveIntensity: 0.95,
     roughness: 0.2,
     transparent: true,
     opacity: 0.72
   });
   const outerHalo = new THREE.Mesh(outerHaloGeo, outerHaloMat);
   outerHalo.rotation.set(Math.PI * 0.34, -Math.PI * 0.14, 0);
   root.add(outerHalo);

   const pearls = new THREE.Group();
   const pearlGeo = new THREE.SphereGeometry(0.058, 12, 10);
   const pearlMat = new THREE.MeshPhysicalMaterial({
     color: 0xffffff,
     emissive: 0xa79bff,
     emissiveIntensity: 0.85,
     roughness: 0.1
   });
   for (let i = 0; i < 4; i++) {
     const a = (i * Math.PI) / 2;
     const p = new THREE.Mesh(pearlGeo, pearlMat);
     p.position.set(Math.cos(a) * 1.16, Math.sin(a) * 1.16, 0);
     pearls.add(p);
   }
   outerHalo.add(pearls);

   // 4. Expressive Luminous Capsule Eyes + Crisp Catchlights
   const eyeMat = new THREE.MeshPhysicalMaterial({
     color: 0xffffff,
     emissive: 0xc4b5fd,
     emissiveIntensity: 0.95,
     roughness: 0.08,
     clearcoat: 1.0
   });
   const glintMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

   function makeCapsuleEye(xOffset) {
     const g = new THREE.Group();
     const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.13, 16), eyeMat);
     const top = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), eyeMat);
     top.position.y = 0.065;
     const bot = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), eyeMat);
     bot.position.y = -0.065;

     const glint = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 12), glintMat);
     glint.position.set(-0.028, 0.055, 0.088);

     g.add(cyl, top, bot, glint);
     g.position.set(xOffset, 0.04, 0.80);
     g.scale.set(1.0, 1.0, 0.56);
     g.rotation.y = xOffset * 0.28;
     return g;
   }

   const leftEye = makeCapsuleEye(-0.24);
   const rightEye = makeCapsuleEye(0.24);
   root.add(leftEye, rightEye);

   eclipseSendStage.renderer = renderer;
   eclipseSendStage.scene = scene;
   eclipseSendStage.camera = camera;
   eclipseSendStage.root = root;
   eclipseSendStage.corona = corona;
   eclipseSendStage.outerHalo = outerHalo;
   eclipseSendStage.pearls = pearls;
   eclipseSendStage.leftEye = leftEye;
   eclipseSendStage.rightEye = rightEye;
 }

 function setSendEclipsePhase(newPhase) {
   initSendEclipse3D();
   eclipseSendStage.phase = newPhase;
   eclipseSendStage.phaseStart = performance.now();

   if (newPhase !== 'idle' && !eclipseSendStage.rafId) {
     eclipseSendStage.rafId = requestAnimationFrame(renderSendEclipseLoop);
   }
 }

 function renderSendEclipseLoop(now) {
   if (eclipseSendStage.phase === 'idle') {
     eclipseSendStage.rafId = null;
     return;
   }

   const { renderer, scene, camera, root, corona, outerHalo, pearls, leftEye, rightEye, phase, phaseStart } = eclipseSendStage;
   if (!renderer || !root) return;

   const elapsed = (now - phaseStart) * 0.001;
   const t = now * 0.001;

   if (phase === 'signing') {
     // SWOOSH IN: Sweeps in from lower-left with a 360° spin and locks onto center stage
     const p = Math.min(1, elapsed / 0.52);
     const easeOutBack = 1 + 2.1 * Math.pow(p - 1, 3) + 1.1 * Math.pow(p - 1, 2);
     const clampedEase = Math.min(1.06, Math.max(0, easeOutBack));

     root.position.set(
       -1.45 * (1 - clampedEase),
       -1.15 * (1 - clampedEase) + Math.sin(t * 4.5) * 0.03,
       -1.2 * (1 - clampedEase)
     );
     root.rotation.y = (1 - clampedEase) * Math.PI * 2 + Math.sin(t * 3) * 0.1;
     root.rotation.z = -0.35 * (1 - clampedEase);
     const s = 0.35 + 0.65 * clampedEase;
     root.scale.setScalar(s);

     corona.material.emissive.setHex(0x8b7cf6);
     corona.material.emissiveIntensity = 1.5;
     pearls.rotation.z = t * 2.2;

     const blink = elapsed > 0.42 && elapsed < 0.56 ? 0.16 : 1.0;
     leftEye.scale.y = blink;
     rightEye.scale.y = blink;

   } else if (phase === 'flight') {
     // HIGH-VELOCITY ORBITAL SPIN & RELAY PULSE
     const burstS = eclipseSendStage.burstS || 1.15;
     const spinProgress = Math.min(1, elapsed / burstS);
     const twoSpins = (1 - Math.pow(1 - spinProgress, 2.4)) * Math.PI * 4;
     // The wait can run 10s, so the burst settles into a slow turn instead of
     // stopping dead and sitting there.
     const drift = Math.max(0, elapsed - burstS) * 0.6;
     root.position.set(0, Math.sin(t * 8) * 0.04, 0);
     root.rotation.y = twoSpins + drift;
     root.rotation.x = Math.sin(spinProgress * Math.PI) * 0.18;
     root.rotation.z = Math.sin(t * 7) * 0.08;
     root.scale.setScalar(1.0 + Math.sin(spinProgress * Math.PI) * 0.08);

     corona.material.emissive.setHex(spinProgress > 0.55 ? 0x38bdf8 : 0x8b7cf6);
     corona.material.emissiveIntensity = 1.9 + Math.sin(t * 14) * 0.35;
     outerHalo.rotation.z = t * 4.5;
     pearls.rotation.z = t * 5.2;

     leftEye.scale.y = 1.0;
     rightEye.scale.y = 1.0;

   } else if (phase === 'complete') {
     // SWOOSH OUT: Rockets diagonally upper-right as the Emerald Checkmark springs in
     const p = Math.min(1, elapsed / 0.32);
     const launch = p * p * p;
     root.position.set(launch * 2.2, launch * 2.2, -launch * 1.2);
     root.rotation.y = launch * Math.PI * 1.5;
     root.rotation.z = -launch * 0.45;
     root.scale.setScalar(Math.max(0.05, 1 - launch * 0.75));
   }

   renderer.render(scene, camera);
   eclipseSendStage.rafId = requestAnimationFrame(renderSendEclipseLoop);
 }

 // =========================================================================
 // TACTILE SHIELDED FLIGHT CONFIRMATION SEQUENCE (5 to 10s)
 // =========================================================================
 let sendSequenceComplete = false;
 let sendTimers = [];

 function setSendStepIndicator(step) {
   const d1 = document.getElementById('stepDot1');
   const d2 = document.getElementById('stepDot2');
   const d3 = document.getElementById('stepDot3');
   if (!d1 || !d2 || !d3) return;

   d1.className = 'send-step-pill h-1.5 rounded-full ' + (step === 1 ? 'w-6 bg-[#8B7CF6]' : 'w-2 bg-emerald-500');
   d2.className = 'send-step-pill h-1.5 rounded-full ' + (step === 2 ? 'w-6 bg-[#38BDF8]' : step > 2 ? 'w-2 bg-emerald-500' : 'w-2 bg-[var(--track-off)]');
   d3.className = 'send-step-pill h-1.5 rounded-full ' + (step === 3 ? 'w-6 bg-emerald-500' : 'w-2 bg-[var(--track-off)]');
 }

 // Copy for the wait. The confirmation never changes: it is always the same
 // closing line, so the facts live in the flight phase, where a send that takes
 // five to ten seconds leaves time to actually read one.
 const SEND_FLIGHT_LINES = [
 'Go grab a coffee, we got this…',
 'Route is private. Take your time…',
 'Blending in with the crowd…',
 'Making a few thousand wallets look alike…',
 'No trail to follow. Sit tight…',
 'On its way, with no return address…'
 ];

 const SEND_IDLE_FACTS = [
 'Did you know a public address records every payment it ever received?',
 'Did you know the first Bitcoin trade bought two pizzas for 10,000 BTC?',
 'Did you know Bitcoin stops at 21 million coins and no more?',
 'Did you know a seed phrase is the wallet? Whoever reads it owns it.',
 'Did you know Solana finalizes a block in about 400 milliseconds?',
 'Did you know blockchains are copied to thousands of machines, so nothing is ever really deleted?',
 'Did you know most people reuse one address for years, and that history is public?',
 'Did you know crypto comes from kryptos, the Greek word for hidden?',
 'Did you know millions of BTC are estimated lost forever to forgotten keys?',
 'Did you know a wallet never holds coins? It holds the keys that prove you can move them.',
 'Did you know a Bitcoin block is found roughly every ten minutes?',
 'Did you know Satoshi Nakamoto has never been identified?',
 'Did you know the smallest bitcoin is a satoshi, one hundred millionth of a coin?',
 'Did you know Ethereum cut its energy use by about 99.9 percent when it moved to proof of stake?',
 'Did you know the Bitcoin whitepaper is nine pages long?',
 'Did you know a transaction cannot be undone once it is confirmed?',
 'Did you know anyone with your address can read your entire balance?',
 'Did you know a hash is a fingerprint? Change one character and the output changes completely.',
 'Did you know no one has ever spent the same coin twice on the same chain?',
 'Did you know Bitcoin pizza day is May 22?',
 'Did you know the Bitcoin genesis block has a newspaper headline baked into it?',
 'Did you know an address is not a name? It says nothing about who owns it.',
 'Did you know change addresses exist so your change does not point straight back at you?',
 'Did you know timing and amounts identify people far more often than addresses do?',
 'Did you know a public RPC can link your wallet to your home IP address?',
 'Did you know the same address used twice links both payments forever?',
 'Did you know stablecoins are tokens built to hold a fixed value, usually one dollar?',
 'Did you know gas fees pay for computation, not for the size of the transfer?',
 'Did you know address poisoning works by sending dust from an address that looks like yours?',
 'Did you know no real service will ever ask for your seed phrase?',
 'Did you know the Bitcoin symbol joined Unicode in 2017?',
 'Did you know SHA-256 has never had two inputs produce the same output?'
 ];

 let lastSendFact = '';

 function pickSendLine(pool) {
 return pool[Math.floor(Math.random() * pool.length)];
 }

 function buildSendFactPool() {
 const sends = walletState.history.filter(tx => tx.type === 'send').length;
 const contacts = walletState.recentContacts.length;
 const tokens = Object.keys(walletState.tokens).length;
 const pool = SEND_IDLE_FACTS.slice();
 if (sends > 0) {
 pool.push(`Did you know this wallet has sent ${sends} time${sends === 1 ? '' : 's'}?`);
 }
 if (contacts > 0) {
 pool.push(`Did you know you have ${contacts} contact${contacts === 1 ? '' : 's'} saved here?`);
 }
 pool.push(`Did you know you are holding ${tokens} tokens right now?`);
 return pool;
 }

 function pickSendFact() {
 const pool = buildSendFactPool();
 const candidates = pool.filter(line => line !== lastSendFact);
 const choices = candidates.length ? candidates : pool;
 lastSendFact = pickSendLine(choices);
 return lastSendFact;
 }

 // Handles stay as typed. Raw addresses are shortened so the ticket stays one line.
 function formatSendTicketRecipient(recipient) {
 const clean = (recipient || '').trim();
 const isNamed = clean.includes('.') || clean.startsWith('@');
 return isNamed ? clean : shortAddrFor(clean);
 }

 // How long a send takes. This build simulates it, but it is the single source
 // the overlay is built from: the animation lasts exactly as long as the send,
 // and a send short enough to read no fact simply shows none. A real build
 // returns the measured time from signature to confirmation here and every
 // branch below keeps working.
 function getSendDurationMs() {
   return 2200 + Math.floor(Math.random() * 7800);
 }

 // Send audio, synthesized so there is no asset to fetch and each cue can be
 // fired from the phase it belongs to. The context is built on the tap that
 // starts a send, which is a user gesture, so playback is allowed.
 const vantaMotionAudio = (function () {
   let ctx = null;
   let noiseBuffer = null;

   function getContext() {
     if (!soundEnabled()) return null;
     if (!ctx) {
       const AudioCtx = window.AudioContext || window.webkitAudioContext;
       if (AudioCtx) ctx = new AudioCtx();
     }
     if (ctx && ctx.state === 'suspended') {
       ctx.resume().catch(() => {});
     }
     return ctx;
   }

   function unlockAudio() {
     try {
       const ac = getContext();
       if (ac && ac.state === 'suspended') ac.resume().catch(() => {});
     } catch (e) {}
   }

   function getNoiseBuffer(ac) {
     if (noiseBuffer) return noiseBuffer;
     const length = Math.floor(ac.sampleRate * 0.45);
     const buf = ac.createBuffer(1, length, ac.sampleRate);
     const data = buf.getChannelData(0);
     for (let i = 0; i < length; i++) {
       data[i] = Math.random() * 2 - 1;
     }
     noiseBuffer = buf;
     return buf;
   }

   // Phase 1: Soft Air Swoosh-In
   function playSwooshIn() {
     try {
       const ac = getContext();
       if (!ac) return;
       const now = ac.currentTime;

       const noise = ac.createBufferSource();
       noise.buffer = getNoiseBuffer(ac);

       const bp = ac.createBiquadFilter();
       bp.type = 'bandpass';
       bp.Q.setValueAtTime(1.8, now);
       bp.frequency.setValueAtTime(260, now);
       bp.frequency.exponentialRampToValueAtTime(1400, now + 0.34);

       const gain = ac.createGain();
       gain.gain.setValueAtTime(0.0001, now);
       gain.gain.linearRampToValueAtTime(0.22, now + 0.14);
       gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);

       noise.connect(bp);
       bp.connect(gain);
       gain.connect(ac.destination);
       noise.start(now);
       noise.stop(now + 0.42);
     } catch (e) {}
   }

   // Phase 2: Fast Mechanical Cash-Register Counter Tally & Drawer Slide
   function playOrbitalSpin() {
     try {
       const ac = getContext();
       if (!ac) return;
       const now = ac.currentTime;

       // Rapid-fire mechanical register drum ticks (fast count)
       const tickTimes = [
         0.02, 0.065, 0.11, 0.155, 0.20, 0.245, 0.29, 0.335,
         0.38, 0.425, 0.47, 0.515, 0.56, 0.61, 0.665, 0.725, 0.79
       ];

       tickTimes.forEach((offset, idx) => {
         const t0 = now + offset;

         // Crisp metallic key-lever transient
         const clickNoise = ac.createBufferSource();
         clickNoise.buffer = getNoiseBuffer(ac);

         const bp = ac.createBiquadFilter();
         bp.type = 'bandpass';
         bp.Q.setValueAtTime(5.6, t0);
         bp.frequency.setValueAtTime(2200 + idx * 85, t0);

         const nGain = ac.createGain();
         nGain.gain.setValueAtTime(0.0001, t0);
         nGain.gain.linearRampToValueAtTime(0.32, t0 + 0.002);
         nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);

         clickNoise.connect(bp);
         bp.connect(nGain);
         nGain.connect(ac.destination);
         clickNoise.start(t0);
         clickNoise.stop(t0 + 0.028);

         // Resonant brass gear-pin snap
         const pinOsc = ac.createOscillator();
         const pinGain = ac.createGain();
         pinOsc.type = 'triangle';
         pinOsc.frequency.setValueAtTime(1620 + idx * 55, t0);
         pinOsc.frequency.exponentialRampToValueAtTime(820, t0 + 0.022);

         pinGain.gain.setValueAtTime(0.0001, t0);
         pinGain.gain.linearRampToValueAtTime(0.14, t0 + 0.002);
         pinGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);

         pinOsc.connect(pinGain);
         pinGain.connect(ac.destination);
         pinOsc.start(t0);
         pinOsc.stop(t0 + 0.028);
       });

       // Cash-drawer spring release & rail slide (0.80s -> 1.15s)
       const slideStart = now + 0.80;
       const slideNoise = ac.createBufferSource();
       slideNoise.buffer = getNoiseBuffer(ac);

       const railFilter = ac.createBiquadFilter();
       railFilter.type = 'bandpass';
       railFilter.Q.setValueAtTime(3.4, slideStart);
       railFilter.frequency.setValueAtTime(980, slideStart);
       railFilter.frequency.exponentialRampToValueAtTime(2450, slideStart + 0.34);

       const slideGain = ac.createGain();
       slideGain.gain.setValueAtTime(0.0001, slideStart);
       slideGain.gain.linearRampToValueAtTime(0.24, slideStart + 0.04);
       slideGain.gain.exponentialRampToValueAtTime(0.0001, slideStart + 0.36);

       slideNoise.connect(railFilter);
       railFilter.connect(slideGain);
       slideGain.connect(ac.destination);
       slideNoise.start(slideStart);
       slideNoise.stop(slideStart + 0.38);

       // Drawer latch thud
       const latchOsc = ac.createOscillator();
       const latchGain = ac.createGain();
       latchOsc.type = 'sine';
       latchOsc.frequency.setValueAtTime(220, slideStart);
       latchOsc.frequency.exponentialRampToValueAtTime(76, slideStart + 0.14);

       latchGain.gain.setValueAtTime(0.0001, slideStart);
       latchGain.gain.linearRampToValueAtTime(0.2, slideStart + 0.008);
       latchGain.gain.exponentialRampToValueAtTime(0.0001, slideStart + 0.16);

       latchOsc.connect(latchGain);
       latchGain.connect(ac.destination);
       latchOsc.start(slideStart);
       latchOsc.stop(slideStart + 0.18);
     } catch (e) {}
   }

   // Phase 3: Upward Air Whoosh-Out + Double "Ding-Ding" Cash-Bell Chime
   function playSwooshOutAndChime() {
     try {
       const ac = getContext();
       if (!ac) return;
       const now = ac.currentTime;

       const noise = ac.createBufferSource();
       noise.buffer = getNoiseBuffer(ac);

       const hp = ac.createBiquadFilter();
       hp.type = 'bandpass';
       hp.Q.setValueAtTime(2.2, now);
       hp.frequency.setValueAtTime(480, now);
       hp.frequency.exponentialRampToValueAtTime(2800, now + 0.28);

       const nGain = ac.createGain();
       nGain.gain.setValueAtTime(0.0001, now);
       nGain.gain.linearRampToValueAtTime(0.22, now + 0.1);
       nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

       noise.connect(hp);
       hp.connect(nGain);
       nGain.connect(ac.destination);
       noise.start(now);
       noise.stop(now + 0.36);

       const notes = [
         { freq: 1046.50, delay: 0.10, dur: 0.52, gain: 0.18 },
         { freq: 1318.51, delay: 0.24, dur: 0.85, gain: 0.22 }
       ];

       notes.forEach(note => {
         const t0 = now + note.delay;
         const osc = ac.createOscillator();
         const overtone2 = ac.createOscillator();
         const bellPartial = ac.createOscillator();

         const gain = ac.createGain();
         const overGain2 = ac.createGain();
         const partialGain = ac.createGain();

         osc.type = 'sine';
         osc.frequency.setValueAtTime(note.freq, t0);

         overtone2.type = 'sine';
         overtone2.frequency.setValueAtTime(note.freq * 2, t0);

         bellPartial.type = 'sine';
         bellPartial.frequency.setValueAtTime(note.freq * 2.756, t0);

         gain.gain.setValueAtTime(0.0001, t0);
         gain.gain.linearRampToValueAtTime(note.gain, t0 + 0.008);
         gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.dur);

         overGain2.gain.setValueAtTime(0.28, t0);
         overGain2.gain.exponentialRampToValueAtTime(0.01, t0 + note.dur * 0.65);

         partialGain.gain.setValueAtTime(0.16, t0);
         partialGain.gain.exponentialRampToValueAtTime(0.001, t0 + note.dur * 0.32);

         osc.connect(gain);
         overtone2.connect(overGain2);
         overGain2.connect(gain);
         bellPartial.connect(partialGain);
         partialGain.connect(gain);
         gain.connect(ac.destination);

         osc.start(t0);
         overtone2.start(t0);
         bellPartial.start(t0);
         osc.stop(t0 + note.dur + 0.03);
         overtone2.stop(t0 + note.dur + 0.03);
         bellPartial.stop(t0 + note.dur + 0.03);
       });
     } catch (e) {}
   }

   return { unlockAudio, playSwooshIn, playOrbitalSpin, playSwooshOutAndChime };
 })();

 let sendInFlight = false;
 let sendCopyTimer = null;

 /** Put the slider back at the start after a send, a failure or a close. */
 function resetSendSlider() {
  const thumb = document.getElementById('sendSlideThumb');
  const label = document.getElementById('sendSlideLabel');
  const chevrons = document.getElementById('sendSlideChevrons');
  if (thumb) {
    thumb.style.transition = 'none';
    thumb.style.transform = 'translateX(0px)';
  }
  if (label) label.style.opacity = '1';
  if (chevrons) chevrons.style.opacity = '1';
 }

 function setSendStageCopy(title, subtitle) {
  const titleEl = document.getElementById('sendStageTitle');
  const subEl = document.getElementById('sendStageSubtitle');
  if (titleEl) titleEl.textContent = title;
  if (subEl) subEl.textContent = subtitle;
 }


 function openSendOverlay({ amountText, recipientText }) {
  const overlay = document.getElementById('sendOverlay');
  if (!overlay) return;
  const amountEl = document.getElementById('sendTicketAmount');
  const recipientEl = document.getElementById('sendTicketRecipient');
  if (amountEl) amountEl.textContent = amountText;
  if (recipientEl) recipientEl.textContent = recipientText;

  sendSequenceComplete = false;
  const doneWrap = document.getElementById('sendDoneWrap');
  if (doneWrap) doneWrap.classList.add('opacity-0', 'translate-y-3', 'pointer-events-none');

  overlay.classList.remove('phase-flight', 'phase-complete', 'send-failed');
  overlay.classList.add('active', 'phase-signing');
  document.getElementById('walletApp')?.classList.add('send-open');

  const topLabel = document.getElementById('sendTopLabel');
  const topDot = document.getElementById('sendTopDot');
  if (topLabel) topLabel.textContent = 'Private send';
  if (topDot) topDot.className = 'w-2 h-2 rounded-full bg-[#8B7CF6] animate-pulse';

  setSendStageCopy('Signing', 'Waking up Vanta…');
  setSendStepIndicator(1);
  setSendEclipsePhase('signing');
 }

 function finishSendOverlay({ ok, title, subtitle }) {
  if (sendCopyTimer) {
    clearInterval(sendCopyTimer);
    sendCopyTimer = null;
  }
  const overlay = document.getElementById('sendOverlay');
  if (!overlay) return;
  overlay.classList.remove('phase-signing', 'phase-flight');
  overlay.classList.add('phase-complete');
  overlay.classList.toggle('send-failed', !ok);
  setSendStageCopy(title, subtitle);
  setSendStepIndicator(3);
  setSendEclipsePhase('complete');
  if (ok) vantaMotionAudio.playSwooshOutAndChime();

  const topLabel = document.getElementById('sendTopLabel');
  const topDot = document.getElementById('sendTopDot');
  if (topLabel) topLabel.textContent = ok ? 'Sent' : 'Not sent';
  if (topDot) {
    topDot.className = ok
      ? 'w-2 h-2 rounded-full bg-emerald-500'
      : 'w-2 h-2 rounded-full bg-rose-500';
  }

  sendSequenceComplete = true;
  const doneWrap = document.getElementById('sendDoneWrap');
  if (doneWrap) doneWrap.classList.remove('opacity-0', 'translate-y-3', 'pointer-events-none');
 }

 /** Turn engine and SDK failures into something a person can act on. */
 function sendErrorMessage(err) {
  const text = String(err?.message || err || '');
  if (/not enough/i.test(text)) return text;
  if (/NOT_REGISTERED|not registered/i.test(text)) return 'That address can not receive privately';
  if (/prover|proof|attest/i.test(text)) return 'The private proof service did not answer. Try again.';
  if (/blockhash|expired/i.test(text)) return 'That took too long. Try again.';
  if (/timeout|fetch|network|rpc/i.test(text)) return 'Can not reach the network. Try again.';
  return 'The send did not go through.';
 }

 async function triggerLazySendSequence() {
  if (sendInFlight) return;

  const recipient = resolveSendRecipient();
  if (!recipient.ok) {
    showToast(recipient.error);
    resetSendSlider();
    return;
  }

  const symbol = walletState.lazySend.token;
  const token = walletState.tokens[symbol];
  const amount = Number(walletState.lazySend.amount);
  if (!(amount > 0)) {
    showToast('Enter an amount');
    resetSendSlider();
    return;
  }
  if (!token || amount > token.balance + 1e-9) {
    showToast(`Not enough ${symbol}`);
    resetSendSlider();
    return;
  }

  sendInFlight = true;
  let flightTimer = null;
  try {
    // A private send moves money, so the device gets the same confirmation the
    // sweep gets. A browser without the bridge allows the move.
    const biometrics = window.vantaBiometrics;
    if (biometrics && typeof biometrics.confirm === 'function') {
      const allowed = await biometrics.confirm({
        title: `Send ${amount.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symbol}`,
        subtitle: `Confirm to pay ${recipient.label}.`,
        notify: showToast,
      });
      if (!allowed) {
        resetSendSlider();
        return;
      }
    }

    closeSheet();
    openSendOverlay({
      amountText: `${amount.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${symbol}`,
      recipientText: formatSendTicketRecipient(recipient.label),
    });
    // Created inside the tap that started the send, which is the only kind of
    // gesture iOS lets start an AudioContext.
    vantaMotionAudio.unlockAudio();
    vantaMotionAudio.playSwooshIn();

    // Signing is local and quick; the long wait is the proof. Move to the flight
    // copy only once the engine is actually working, not on a fixed delay.
    const engine = await engineReady();
    flightTimer = setTimeout(() => {
      const overlay = document.getElementById('sendOverlay');
      if (!overlay || sendSequenceComplete) return;
      overlay.classList.remove('phase-signing');
      overlay.classList.add('phase-flight');
      setSendStepIndicator(2);
      setSendStageCopy('Sending', pickSendLine(SEND_FLIGHT_LINES));
      setSendEclipsePhase('flight');
      vantaMotionAudio.playOrbitalSpin();
      sendCopyTimer = setInterval(() => {
        setSendStageCopy('Sending', pickSendLine(SEND_FLIGHT_LINES));
      }, 2400);
    }, 900);

    const result = await engine.send({ recipient: recipient.address, symbol, amount });
    clearTimeout(flightTimer);
    flightTimer = null;

    const settled = Number(result?.amount ?? amount);
    const shown = settled.toLocaleString('en-US', { maximumFractionDigits: 4 });
    const usd = token.usdRate ? `$${(settled * token.usdRate).toFixed(2)}` : '';

    recordHistory({
      id: `tx-${Date.now()}`,
      type: 'send',
      title: `Sent ${symbol}`,
      time: 'Just now',
      at: Date.now(),
      amount: `-${shown} ${symbol}`,
      usdValue: usd,
      counterparty: recipient.label,
      fee: 'Network',
      txHash: result?.signature || '',
      explorerUrl: result?.signature ? getExplorerUrl(result.signature) : '',
      status: result?.confirmed ? 'Done' : 'Submitted',
    });
    upsertRecentContact(recipient.label, settled, symbol, recipient.address);

    finishSendOverlay({
      ok: true,
      title: result?.confirmed ? 'Sent' : 'Submitted',
      subtitle: result?.confirmed
        ? 'It is settled on chain.'
        : 'It is on its way. Check Activity in a moment.',
    });
    window.vantaRefreshPortfolio?.();
    notifyRecipient(recipient.address, {
      amount: settled,
      symbol,
      usd: token.usdRate ? Number((settled * token.usdRate).toFixed(2)) : null,
    });
  } catch (err) {
    if (flightTimer) clearTimeout(flightTimer);
    console.warn('[vanta] send failed:', err);
    finishSendOverlay({ ok: false, title: 'Not sent', subtitle: sendErrorMessage(err) });
    resetSendSlider();
  } finally {
    sendInFlight = false;
  }
 }

 /**
 * Paint the balances the chain answered. Nothing here invents a number: a
 * missing price renders a dash, and a private balance the indexer could not
 * read is called out instead of being shown as zero.
 */
const balanceTickers = new WeakMap();
function animateAmount(el, value, format) {
 if (!el) return;
 const state = balanceTickers.get(el);
 if (value == null) {
   if (state?.raf) cancelAnimationFrame(state.raf);
   balanceTickers.delete(el);
   el.textContent = '--';
   return;
 }
 const from = state?.value;
 const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
 if (from == null || still || Math.abs(value - from) < 1e-9) {
   if (state?.raf) cancelAnimationFrame(state.raf);
   balanceTickers.set(el, { value });
   el.textContent = format(value);
   return;
 }
 if (state?.raf) cancelAnimationFrame(state.raf);
 const start = performance.now();
 const duration = 650;
 const step = (now) => {
   const t = Math.min(1, (now - start) / duration);
   const eased = 1 - Math.pow(1 - t, 3);
   el.textContent = format(from + (value - from) * eased);
   if (t < 1) balanceTickers.get(el).raf = requestAnimationFrame(step);
   else balanceTickers.set(el, { value });
 };
 balanceTickers.set(el, { value: from, raf: requestAnimationFrame(step) });
}

/** Paint a value, or a shimmer while the first read is still running. */
function paintAmount(el, value, format, loading) {
 if (!el) return;
 if (loading && value == null) {
 const state = balanceTickers.get(el);
 if (state?.raf) cancelAnimationFrame(state.raf);
 balanceTickers.delete(el);
 el.textContent = '';
 el.classList.add('balance-skeleton');
 return;
 }
 el.classList.remove('balance-skeleton');
 animateAmount(el, value, format);
}

// The last painted read, so the next launch opens on real numbers instead of a
// skeleton. Keyed by owner and only painted when the mirror says the same wallet
// is active, so switching wallets never shows the other one's balance.
const LAST_PORTFOLIO_KEY = 'vanta-last-portfolio';

function rememberPortfolio(snapshot) {
 if (!snapshot?.owner) return;
 if (snapshot.totalUsd == null && snapshot.sol == null) return;
 try {
 localStorage.setItem(LAST_PORTFOLIO_KEY, JSON.stringify({
 ...snapshot,
 privateLoading: false,
 pendingSync: false,
 pendingPartial: false,
 holdingsError: '',
 privateStale: false,
 }));
 } catch (err) {}
}

function lastPortfolioFor(owner) {
 if (!owner) return null;
 try {
 const saved = JSON.parse(localStorage.getItem(LAST_PORTFOLIO_KEY) || 'null');
 if (saved?.owner === owner) return saved;
 } catch (err) {}
 return null;
}
window.vantaLastPortfolio = lastPortfolioFor;

let launchRevealed = false;
const LAUNCH_MIN_MS = 260;

/**
 * Fade the cover once there are numbers behind it. The floor keeps it on screen
 * for one beat instead of vanishing in the same frame the page parses.
 */
function revealApp() {
 if (launchRevealed) return;
 launchRevealed = true;
 const cover = document.getElementById('launchCover');
 if (!cover) return;
 requestAnimationFrame(() => {
 const wait = Math.max(0, LAUNCH_MIN_MS - performance.now());
 setTimeout(() => {
 cover.classList.add('is-done');
 setTimeout(() => cover.remove(), 600);
 }, wait);
 });
}

function paintLastPortfolio() {
 let owner = null;
 try {
 owner = JSON.parse(localStorage.getItem('vanta-wallet') || 'null')?.publicKey || null;
 } catch (err) {
 revealApp();
 return;
 }
 const saved = lastPortfolioFor(owner);
 if (saved) {
 paintPortfolio(saved);
 const note = document.getElementById('portfolioBalanceNote');
 if (note) note.textContent = '';
 revealApp();
 return;
 }
 // Nothing saved for this wallet: keep the cover up until the first live read
 // paints something. The boot code holds a safety timeout so it cannot stick.
}

function paintPortfolio(snapshot) {
 if (!snapshot) return;
 revealApp();
 rememberPortfolio(snapshot);
 const usd = (value) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 const amount = (value) => value.toLocaleString('en-US', { maximumFractionDigits: 4 });
 const loading = snapshot.privateLoading;
 const heroEl = document.getElementById('portfolioBalance');
 paintAmount(heroEl, snapshot.totalUsd, usd, loading);

 const noteEl = document.getElementById('portfolioBalanceNote');
 if (noteEl) {
 if (snapshot.holdingsError) noteEl.textContent = 'Can not reach the network. Try again in a moment.';
 else if (snapshot.pendingPartial) noteEl.textContent = 'Almost there. Showing what we have so far.';
 else if (snapshot.pendingSync) noteEl.textContent = 'Your deposit landed. It will show up in a moment.';
 else if (snapshot.privateLoading) noteEl.textContent = '';
 else if (!snapshot.privateReadable && snapshot.privateStale) noteEl.textContent = 'You are offline. Showing your last balance.';
 else if (!snapshot.privateReadable) noteEl.textContent = 'Can not load your balance right now.';
 else if (snapshot.totalUsd == null) noteEl.textContent = 'Prices are unavailable right now.';
 else noteEl.textContent = '';
 }

 const solEl = document.getElementById('portfolioSolCardBal');
 paintAmount(solEl, snapshot.sol, amount, loading);
 const solUsdEl = document.getElementById('portfolioSolCardUsd');
 const solUsd = snapshot.sol != null && snapshot.solPriceUsd != null ? snapshot.sol * snapshot.solPriceUsd : null;
 paintAmount(solUsdEl, solUsd, usd, loading);

 const tokenCard = document.getElementById('tokenCard');
 const token = snapshot.token;
 if (tokenCard) tokenCard.classList.toggle('hidden', !token);
 if (token) {
 const isUsdt = token.mint === window.vantaUsdtMint;
 const isUsdc = token.symbol === 'USDC';
 const nameEl = document.getElementById('tokenCardName');
 if (nameEl) nameEl.textContent = token.name;
 const symbolEl = document.getElementById('tokenCardSymbol');
 if (symbolEl) symbolEl.textContent = token.symbol;
 const glyphEl = document.getElementById('tokenCardGlyph');
 if (glyphEl) {
 glyphEl.textContent = token.symbol.slice(0, 1);
 glyphEl.classList.toggle('hidden', isUsdt || isUsdc);
 }
 const tetherIcon = document.getElementById('tokenCardTetherIcon');
 if (tetherIcon) tetherIcon.classList.toggle('hidden', !isUsdt);
 const usdcIcon = document.getElementById('tokenCardUsdcIcon');
 if (usdcIcon) usdcIcon.classList.toggle('hidden', !isUsdc);
 const iconEl = document.getElementById('tokenCardIcon');
 if (iconEl) iconEl.style.background = isUsdt ? '#26A17B' : isUsdc ? '#2775CA' : 'var(--solid)';
 const optionsEl = document.getElementById('tokenCardOptions');
 if (optionsEl) optionsEl.classList.toggle('hidden', !isUsdt);
 // Gifts are local links, so any token this build can name can be gifted.
 // An unknown mint has no entry in walletState.tokens and stays display-only.
 const giftEl = document.getElementById('tokenCardGift');
 if (giftEl) giftEl.classList.toggle('hidden', !(isUsdt || isUsdc));
 paintAmount(document.getElementById('portfolioTokenCardBal'), token.amount, amount, loading);
 paintAmount(document.getElementById('portfolioTokenCardUsd'), token.usd, usd, loading);
 }

 // The sheets read these values, so they follow the same numbers.
 if (walletState.tokens.SOL) {
 walletState.tokens.SOL.balance = snapshot.sol ?? 0;
 walletState.tokens.SOL.usdRate = snapshot.solPriceUsd ?? 0;
 }
 if (walletState.tokens.USDT) walletState.tokens.USDT.balance = snapshot.usdt;
 if (walletState.tokens.USDC) walletState.tokens.USDC.balance = snapshot.token?.symbol === 'USDC' ? snapshot.token.amount : 0;
}

 function handleOverlayTap(e) {
 if (sendSequenceComplete && e.target === document.getElementById('sendOverlay')) {
 dismissSendOverlay();
 }
 }function dismissSendOverlay() {
 const overlay = document.getElementById('sendOverlay');
 if (sendCopyTimer) {
   clearInterval(sendCopyTimer);
   sendCopyTimer = null;
 }
 overlay.classList.remove('active', 'phase-signing', 'phase-flight', 'phase-complete', 'send-failed');
 document.getElementById('walletApp')?.classList.remove('send-open');
 setSendEclipsePhase('idle');
 resetSendSlider();
 switchTab('Portfolio');
}

 // =========================================================================
// POTS AND GIFT LINKS
// =========================================================================
// A pot is a shielded identity of its own, derived from the wallet seed (see
// core/shareKeys.js). Guests pay its owner address with a private transfer, and
// only the host can read what it holds, because only the host has the
// derivation. There is no local ledger: the number on the card is a chain read.
//
// A gift link carries the claim key. The sender moves the amount onto a fresh
// identity before the link exists, so whoever opens the link can withdraw it.

const POTS_KEY = 'vanta-pots';
const POTS_INTRO_KEY = 'vanta-pots-intro';

/** Last balance read per pot owner, so a card paints before the indexer answers. */
const potBalances = new Map();

function readStore(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : {};
  } catch (err) {
    return {};
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    showToast('Could not save locally');
  }
}

function shareBase() {
  return `${location.origin}${location.pathname}`;
}

/**
 * Shares are identified by these query keys (`core/shareKeys.js` is the
 * parser). A guest opening one must get the share page even with no wallet.
 */
function hasShareLink(search = location.search) {
  const params = new URLSearchParams(search);
  return params.has('pot') || params.has('gift');
}

/**
 * Whether this device has a Vanta wallet, which is what paying requires. The
 * onboarded flag alone can outlive a cleared key store, so a resolved absence
 * of keys (`vantaNoWallet`) wins over it.
 */
function registeredOnVanta() {
  if (window.vantaWalletAddress) return true;
  if (window.vantaNoWallet) return false;
  try {
    return Boolean(localStorage.getItem('vanta-onboarded'));
  } catch (err) {
    return false;
  }
}

/** The account fallback a guest with no wallet gets on the share page. */
function startRegistration() {
  location.href = './onboarding.html' + location.search;
}

/** A claimed gift link holds nothing, so the address bar should not keep it. */
function forgetSpentGift() {
  try {
    const url = new URL(location.href);
    url.searchParams.delete('gift');
    url.searchParams.delete('a');
    url.searchParams.delete('k');
    url.searchParams.delete('n');
    history.replaceState(null, '', url.pathname + url.search);
  } catch (err) {
    // An address bar that keeps the old link is cosmetic.
  }
}

function potLink(pot) {
  const shares = window.vantaShares;
  if (!shares) return '';
  return shares.buildShareLink(shareBase(), {
    kind: 'pot',
    owner: pot.owner,
    title: pot.title,
    target: pot.target,
    token: pot.token
  });
}

/** The pot's balance in its own token, from the last successful read. */
function potAmount(pot) {
  const rows = potBalances.get(pot.owner) || [];
  const row = rows.find((entry) => entry.symbol === pot.token);
  return row ? row.amount : 0;
}

function potUsd(pot) {
  const tok = walletState.tokens[pot.token];
  return potAmount(pot) * (tok ? tok.usdRate : 1);
}

function hasSeenPotsIntro() {
  try {
    return localStorage.getItem(POTS_INTRO_KEY) === '1';
  } catch (err) {
    return false;
  }
}

function renderPotsIntro(next) {
  document.getElementById('sheetBody').innerHTML = `
    <div class="flex flex-col text-center">
      <div class="mx-auto w-[56px] h-[56px] rounded-full bg-[var(--accent-wash)] border border-[var(--hairline)] flex items-center justify-center text-[var(--accent-text)]">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5h16V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M3 7h18v3.5H3z"/><path d="M12 7v14"/><path d="M12 7c-1.4-2.6-4.8-2.9-4.8-.6 0 1.5 2.4 1.5 4.8.6z"/><path d="M12 7c1.4-2.6 4.8-2.9 4.8-.6 0 1.5-2.4 1.5-4.8.6z"/></svg>
      </div>
      <h3 class="mt-3 text-[20px] font-semibold text-[var(--ink-1)] tracking-[-0.025em]">One link people add to.</h3>
      <p class="mt-2 text-[13.5px] text-[var(--ink-2)] leading-[1.48]">
        Start a pot for a group gift, a split, or a shared bill. Everyone chips in with a private transfer, so no one has to share their wallet history.
      </p>

      <div class="mt-4 text-left bg-[var(--surface-2)] border border-[var(--hairline)] rounded-[24px] p-4 flex flex-col gap-3 text-[13px]">
        <div class="flex items-start gap-3">
          <span class="w-6 h-6 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[11.5px] font-bold text-[var(--ink-1)] flex items-center justify-center shrink-0 mt-0.5">1</span>
          <div>
            <div class="font-semibold text-[var(--ink-1)]">Give it a title, add a target if you want</div>
            <div class="text-[12px] text-[var(--ink-2)]">Pick a token and get one shareable link.</div>
          </div>
        </div>
        <div class="flex items-start gap-3">
          <span class="w-6 h-6 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[11.5px] font-bold text-[var(--ink-1)] flex items-center justify-center shrink-0 mt-0.5">2</span>
          <div>
            <div class="font-semibold text-[var(--ink-1)]">Guests pay the pot, not you</div>
            <div class="text-[12px] text-[var(--ink-2)]">The link carries the pot's own address, so no one needs yours.</div>
          </div>
        </div>
        <div class="flex items-start gap-3">
          <span class="w-6 h-6 rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[11.5px] font-bold text-[var(--accent-text)] flex items-center justify-center shrink-0 mt-0.5">3</span>
          <div>
            <div class="font-semibold text-[var(--ink-1)]">Only you see the total</div>
            <div class="text-[12px] text-[var(--ink-2)]">Contributions are private, and the pot's balance decrypts only for its host.</div>
          </div>
        </div>
      </div>

      <button onclick="dismissPotsIntro('${next}')" class="mt-4 w-full h-[54px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-semibold tracking-[-0.01em] tap-scale">
        ${next === 'create' ? 'Create a pot' : 'See pots'}
      </button>
    </div>
  `;
  document.getElementById('sheetBackdrop').classList.add('open');
}

function dismissPotsIntro(next) {
  try {
    localStorage.setItem(POTS_INTRO_KEY, '1');
  } catch (err) {}
  if (next === 'create') openCreatePot(true);
  else openPotsList(true);
}

function renderPotsStrip() {
  const el = document.getElementById('potsTotalDisplay');
  if (!el) return;
  const pots = Object.values(readStore(POTS_KEY)).filter((p) => p.status === 'open');
  const total = pots.reduce((sum, p) => sum + potUsd(p), 0);
  el.textContent = total > 0
    ? `$${Math.round(total).toLocaleString('en-US')}`
    : '$0';
  const label = document.getElementById('potsStripLabel');
  if (label) label.textContent = 'Pots';
}

/** Re-read every pot this device hosts. A failed read keeps the last number. */
async function refreshPotBalances() {
  const engine = window.vantaEngine;
  if (!engine?.shareBalances) return;
  const pots = Object.values(readStore(POTS_KEY));
  await Promise.all(pots.map(async (pot) => {
    try {
      potBalances.set(pot.owner, await engine.shareBalances({ kind: 'pot', code: pot.code }));
    } catch (err) {
      // A pot that cannot be read right now is not a pot that lost money.
    }
  }));
  renderPotsStrip();
}

function openPotsList(bypassIntro = false) {
  if (!bypassIntro && !hasSeenPotsIntro()) {
    renderPotsIntro('list');
    return;
  }
  const pots = Object.values(readStore(POTS_KEY)).sort((a, b) => b.createdAt - a.createdAt);
  const rows = pots.length
    ? pots.map((pot) => `
      <button onclick="openPotDetail('${pot.code}')" class="w-full text-left p-3.5 rounded-[20px] bg-[var(--surface-2)] tap-scale">
        <div class="flex items-center justify-between gap-3">
          <span class="text-[14.5px] font-semibold text-[var(--ink-1)] truncate">${escapeText(pot.title)}</span>
          <span class="text-[13.5px] font-semibold text-[var(--ink-1)] shrink-0">${potAmount(pot).toLocaleString('en-US')} ${pot.token}</span>
        </div>
        <div class="text-[12px] text-[var(--ink-2)] mt-0.5">${pot.status === 'closed' ? 'Closed' : 'Collecting'}</div>
      </button>`).join('')
    : '<p class="text-[13px] text-[var(--ink-2)] text-center py-6">No pots yet. A pot is one link people add to.</p>';

  document.getElementById('sheetBody').innerHTML = `
    <div>
      <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center">Pots</h3>
      <p class="text-[12.5px] text-[var(--ink-2)] text-center mt-0.5">One link people add to. Only you see the total.</p>
      <div class="mt-4 flex flex-col gap-2.5">${rows}</div>
      <button onclick="openCreatePot(true)" class="mt-4 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-medium tap-scale">New pot</button>
    </div>
  `;
  document.getElementById('sheetBackdrop').classList.add('open');
  refreshPotBalances();
}

function openCreatePot(bypassIntro = false) {
  if (!bypassIntro && !hasSeenPotsIntro()) {
    renderPotsIntro('create');
    return;
  }
  document.getElementById('sheetBody').innerHTML = `
    <div>
      <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center">New pot</h3>
      <p class="text-[12.5px] text-[var(--ink-2)] text-center mt-0.5">One link people add to. You can move it out at any time.</p>

      <label class="block text-[12px] text-[var(--ink-2)] mt-4">Title</label>
      <input id="potTitle" maxlength="40" placeholder="Mum's send-off" class="w-full mt-1 h-[46px] px-4 rounded-[16px] bg-[var(--surface-2)] text-[14.5px] text-[var(--ink-1)] outline-none" />

      <div class="flex gap-3 mt-3">
        <div class="flex-1">
          <label class="block text-[12px] text-[var(--ink-2)]">Target (optional)</label>
          <input id="potTarget" type="number" inputmode="decimal" placeholder="2" class="w-full mt-1 h-[46px] px-4 rounded-[16px] bg-[var(--surface-2)] text-[14.5px] text-[var(--ink-1)] outline-none" />
        </div>
        <div class="flex-1">
          <label class="block text-[12px] text-[var(--ink-2)]">Token</label>
          <select id="potToken" class="w-full mt-1 h-[46px] px-3 rounded-[16px] bg-[var(--surface-2)] text-[14.5px] text-[var(--ink-1)] outline-none">
            ${Object.keys(walletState.tokens).map((sym) => `<option value="${sym}"${sym === 'SOL' ? ' selected' : ''}>${sym}</option>`).join('')}
          </select>
        </div>
      </div>

      <button onclick="createPot()" class="mt-4 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-medium tap-scale">Create pot</button>
    </div>
  `;

  document.getElementById('sheetBackdrop').classList.add('open');
}

// A pot is registered on chain, which is one sponsored transaction. The record
// kept here is the title and the target: the money is never in this store.
async function createPot() {
  const title = (document.getElementById('potTitle').value || '').trim();
  if (!title) {
    showToast('Give the pot a title');
    return;
  }
  const shares = window.vantaShares;
  const engine = window.vantaEngine;
  if (!shares || !engine?.createShare) {
    showToast('The privacy engine is not ready');
    return;
  }
  const targetRaw = parseFloat(document.getElementById('potTarget').value);
  const token = document.getElementById('potToken').value;
  const code = shares.makeShareCode();
  showToast('Registering the pot…');
  try {
    const share = await engine.createShare({ kind: 'pot', code });
    const pots = readStore(POTS_KEY);
    pots[code] = {
      code,
      owner: share.owner,
      title,
      target: targetRaw > 0 ? targetRaw : null,
      token,
      createdAt: Date.now(),
      status: 'open'
    };
    writeStore(POTS_KEY, pots);
    renderPotsStrip();
    openPotDetail(code);
  } catch (err) {
    showToast(err?.message || 'Could not create the pot');
  }
}

function paintPotDetail(pot) {
  const total = potAmount(pot);
  const progress = pot.target ? Math.min(100, Math.round((total / pot.target) * 100)) : 0;
  const link = potLink(pot);

  document.getElementById('sheetBody').innerHTML = `
    <div>
      <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center truncate">${escapeText(pot.title)}</h3>
      <p class="text-[12.5px] text-[var(--ink-2)] text-center mt-0.5">${pot.status === 'closed' ? 'Closed' : 'Collecting'} · only you see this</p>

      <div class="mt-4 p-4 rounded-[20px] bg-[var(--surface-2)]">
        <div class="flex items-baseline justify-between">
          <span id="potDetailAmount" class="text-[26px] font-semibold text-[var(--ink-1)] tracking-[-0.03em]">${total.toLocaleString('en-US')} ${pot.token}</span>
          ${pot.target ? `<span class="text-[12.5px] text-[var(--ink-2)]">of ${pot.target.toLocaleString('en-US')}</span>` : ''}
        </div>
        ${pot.target ? `<div class="mt-2 h-1.5 rounded-full bg-[var(--track-off)] overflow-hidden"><div class="h-full rounded-full bg-[var(--solid)]" style="width:${progress}%"></div></div>` : ''}
      </div>

      <div class="mt-3 p-3 rounded-[16px] bg-[var(--surface-2)]">
        <div class="text-[11.5px] text-[var(--ink-2)]">Share link</div>
        <div class="text-[12.5px] text-[var(--ink-1)] break-all mt-0.5">${escapeText(link)}</div>
      </div>

      <div class="mt-3 flex gap-2.5">
        <button onclick="copyTextValue('${link}', 'Link copied')" class="flex-1 h-[46px] rounded-full border border-[var(--hairline)] bg-[var(--card)] text-[13.5px] font-semibold text-[var(--ink-1)] tap-scale">Copy link</button>
        <button onclick="openSharePreview('pot', '${pot.code}')" class="flex-1 h-[46px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[13.5px] font-semibold tap-scale">Open</button>
      </div>
      <p class="mt-2 text-[11.5px] text-[var(--ink-2)] text-center">Guests pay the pot directly. Contributions are private.</p>

      ${pot.status === 'open' && total > 0 ? `<button onclick="withdrawPot('${pot.code}')" class="mt-3 w-full h-[46px] rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[13px] font-semibold text-[var(--ink-1)] tap-scale">Move to my private balance</button>` : ''}
    </div>
  `;
  document.getElementById('sheetBackdrop').classList.add('open');
}

async function openPotDetail(code) {
  const pot = readStore(POTS_KEY)[code];
  if (!pot) {
    showToast('Pot not found');
    return;
  }
  paintPotDetail(pot);
  const engine = window.vantaEngine;
  if (!engine?.shareBalances) return;
  try {
    potBalances.set(pot.owner, await engine.shareBalances({ kind: 'pot', code: pot.code }));
  } catch (err) {
    showToast('Could not read the pot yet');
    return;
  }
  const fresh = readStore(POTS_KEY)[code];
  if (fresh && document.getElementById('potDetailAmount')) paintPotDetail(fresh);
}

async function withdrawPot(code) {
  const pot = readStore(POTS_KEY)[code];
  const engine = window.vantaEngine;
  if (!pot || !engine) return;
  const amount = potAmount(pot);
  if (!(amount > 0)) {
    showToast('Nothing to move yet');
    return;
  }
  // A transfer names the owner the shielded identity is registered under, so
  // the sender resolves it back to that identity and the pot stays inside the
  // pool. Naming the shielded address itself would resolve to nothing.
  const owner = engine.get?.().xAddress;
  if (!owner) {
    showToast('The private balance is not ready');
    return;
  }
  showToast('Moving the pot to your private balance…');
  try {
    await engine.transferFromShare({
      kind: 'pot',
      code: pot.code,
      symbol: pot.token,
      amount,
      recipient: owner
    });
    const pots = readStore(POTS_KEY);
    if (pots[code]) {
      pots[code].status = 'closed';
      writeStore(POTS_KEY, pots);
    }
    potBalances.set(pot.owner, []);
    renderPotsStrip();
    openPotDetail(code);
    showToast('Pot moved to your private balance');
  } catch (err) {
    showToast(err?.message || 'Could not move the pot');
  }
}

function openTokenCardGift() {
  const token = window.vantaPortfolio?.token
  if (token && walletState.tokens[token.symbol]) openGiftSheet(token.symbol)
}

function openGiftSheet(symbol) {
  const tok = walletState.tokens[symbol];
  const preset = symbol === 'SOL' ? '0.1' : '25';
  document.getElementById('sheetBody').innerHTML = `
    <div>
      <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center">Gift ${symbol}</h3>
      <p class="text-[12.5px] text-[var(--ink-2)] text-center mt-0.5">A link that holds this amount. Only its holder can claim it.</p>

      <label class="block text-[12px] text-[var(--ink-2)] mt-4">Amount (${symbol})</label>
      <input id="giftAmount" type="number" inputmode="decimal" value="${preset}" class="w-full mt-1 h-[46px] px-4 rounded-[16px] bg-[var(--surface-2)] text-[14.5px] text-[var(--ink-1)] outline-none" />
      <div class="text-[12px] text-[var(--ink-2)] mt-1">You have ${tok.balance.toLocaleString('en-US')} ${symbol}</div>

      <label class="block text-[12px] text-[var(--ink-2)] mt-3">Note (optional)</label>
      <input id="giftNote" maxlength="60" placeholder="for the trip" class="w-full mt-1 h-[46px] px-4 rounded-[16px] bg-[var(--surface-2)] text-[14.5px] text-[var(--ink-1)] outline-none" />

      <button onclick="createGift('${symbol}')" class="mt-4 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-medium tap-scale">Create link</button>
    </div>
  `;
  document.getElementById('sheetBackdrop').classList.add('open');
}

// The amount moves first. A link that exists before the money would be a link
// someone can open for nothing.
async function createGift(symbol) {
  const amount = parseFloat(document.getElementById('giftAmount').value);
  if (!(amount > 0)) {
    showToast('Enter an amount');
    return;
  }
  const note = (document.getElementById('giftNote').value || '').trim();
  const shares = window.vantaShares;
  const engine = window.vantaEngine;
  if (!shares || !engine?.createShare) {
    showToast('The privacy engine is not ready');
    return;
  }
  showToast('Creating the gift…');
  try {
    const code = shares.makeShareCode();
    const share = await engine.createShare({ kind: 'gift', code });
    await engine.send({ recipient: share.owner, symbol, amount });
    const link = shares.buildShareLink(shareBase(), {
      kind: 'gift',
      seed: share.claim,
      amount,
      token: symbol,
      note
    });
    lastGiftLink = link;
    document.getElementById('sheetBody').innerHTML = `
      <div>
        <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center">Gift ready</h3>
        <p class="text-[12.5px] text-[var(--ink-2)] text-center mt-0.5">${amount.toLocaleString('en-US')} ${symbol} is behind this link.</p>

        <div class="mt-4 p-3 rounded-[16px] bg-[var(--surface-2)]">
          <div class="text-[11.5px] text-[var(--ink-2)]">Gift link</div>
          <div class="text-[12.5px] text-[var(--ink-1)] break-all mt-0.5">${escapeText(link)}</div>
        </div>

        <div class="mt-3 flex gap-2.5">
          <button onclick="copyTextValue('${link}', 'Link copied')" class="flex-1 h-[46px] rounded-full border border-[var(--hairline)] bg-[var(--card)] text-[13.5px] font-semibold text-[var(--ink-1)] tap-scale">Copy link</button>
          <button onclick="openSharePreview('gift')" class="flex-1 h-[46px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[13.5px] font-semibold tap-scale">Open</button>
        </div>
        <p class="mt-2 text-[11.5px] text-[var(--ink-2)] text-center">The link is the claim key. Anyone who opens it can take the amount.</p>
      </div>
    `;
  } catch (err) {
    showToast(err?.message || 'Could not create the gift');
  }
}

// -------------------------------------------------------------------------
// SHARE LANDING: the page a guest sees when they open the link
// -------------------------------------------------------------------------

function shareMissing(message) {
  return `
    <div class="min-h-full flex items-center justify-center px-6">
      <p class="text-[14px] text-[var(--ink-2)] text-center max-w-[300px]">${message}</p>
    </div>`;
}

function shareShell(inner) {
  return `
    <div class="min-h-full flex flex-col items-center justify-center px-5 py-10">
      <div class="w-full max-w-[380px]">
        <div class="text-[12px] font-semibold tracking-[0.18em] text-[var(--ink-2)] text-center mb-6">VANTA</div>
        ${inner}
      </div>
    </div>`;
}

const POT_GLYPH = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5h16V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M3 7h18v3.5H3z"/><path d="M12 7v14"/><path d="M12 7c-1.4-2.6-4.8-2.9-4.8-.6 0 1.5 2.4 1.5 4.8.6z"/><path d="M12 7c1.4-2.6 4.8-2.9 4.8-.6 0 1.5-2.4 1.5-4.8.6z"/></svg>`;

/** One-tap amounts, in the pot's own token. */
const POT_CHIPS = Object.freeze({
  SOL: [0.1, 0.25, 0.5, 1],
  USDT: [5, 10, 25, 50],
  USDC: [5, 10, 25, 50]
});
const DEFAULT_POT_CHIPS = Object.freeze([5, 10, 25, 50]);

function potChips(token) {
  return POT_CHIPS[token] || DEFAULT_POT_CHIPS;
}

function potChipMarkup(token) {
  return potChips(token).map((amount) => `
    <button type="button" data-pot-chip="${amount}" class="flex-1 h-[34px] rounded-full bg-[var(--card)] border border-[var(--hairline)] text-[12.5px] font-semibold text-[var(--ink-1)] tap-scale">${amount}</button>`).join('');
}

/** A short burst reused from the claim animation. */
function shareSparks() {
  const vectors = [[-34, -26], [30, -30], [-40, 6], [38, 2], [-22, 30], [24, 28]];
  return vectors.map(([tx, ty], i) => `<span class="claim-spark" style="left:50%;top:50%;--tx:${tx}px;--ty:${ty}px;--rot:${i * 60}deg;animation-delay:${i * 40}ms;background:${i % 2 ? '#8b7cf6' : '#10b981'}"></span>`).join('');
}

function potGuestMarkup(pot, registered) {
  const token = escapeText(pot.token);
  const cta = registered ? 'Add to pot' : 'Create a wallet to chip in';
  const hint = registered
    ? 'Paid from your private balance. No wallet address is shared with the host.'
    : 'Vanta takes about a minute to set up. Your keys stay on this device.';
  return shareShell(`
    <div class="p-5 rounded-[28px] bg-[var(--card)] border border-[var(--hairline)] shadow-[0_12px_34px_rgba(15,23,42,0.08)]">
      <div class="flex items-center gap-3">
        <div class="w-[46px] h-[46px] rounded-[16px] bg-[var(--accent-wash)] border border-[var(--hairline)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
          ${POT_GLYPH}
        </div>
        <div class="min-w-0">
          <div class="text-[11px] font-semibold tracking-[0.14em] text-[var(--ink-2)] uppercase">Pot</div>
          <h1 class="text-[21px] font-semibold text-[var(--ink-1)] tracking-[-0.03em] truncate">${escapeText(pot.title)}</h1>
        </div>
      </div>

      <div class="mt-4 rounded-[20px] bg-[var(--surface-2)] p-4">
        <div class="flex items-baseline justify-between gap-3">
          <span class="text-[12px] text-[var(--ink-2)]">Collecting ${token}</span>
          ${pot.target ? `<span class="text-[12px] text-[var(--ink-2)]">goal ${pot.target.toLocaleString('en-US')} ${token}</span>` : ''}
        </div>
        <div class="mt-1 flex items-center gap-2">
          <input id="potGiveAmount" type="number" inputmode="decimal" min="0" step="any" placeholder="0.00"
            class="flex-1 min-w-0 bg-transparent text-[30px] font-semibold tracking-[-0.03em] text-[var(--ink-1)] outline-none" />
          <span class="text-[14px] font-semibold text-[var(--ink-2)]">${token}</span>
        </div>
        <div id="potGiveUsd" class="h-[16px] text-[12px] text-[var(--ink-2)]"></div>
        <div class="mt-2 flex gap-2">${potChipMarkup(pot.token)}</div>
      </div>

      <button id="potGiveBtn" class="mt-4 w-full h-[50px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-semibold tap-scale">${cta}</button>
      <p class="mt-3 text-[11.5px] text-[var(--ink-2)] text-center leading-relaxed">${hint}</p>

      <details class="mt-3 rounded-[16px] border border-[var(--hairline)] bg-[var(--card)] px-4 py-3">
        <summary class="flex items-center justify-between text-[12.5px] font-semibold text-[var(--ink-1)] cursor-pointer list-none [&::-webkit-details-marker]:hidden">
          How is this private?
          <span class="text-[var(--ink-2)]">+</span>
        </summary>
        <p class="mt-2 text-[12px] text-[var(--ink-2)] leading-[1.5]">Your gift is a private transfer. The host sees the pot grow, never who paid or from which wallet, and you never see what anyone else gave.</p>
      </details>
    </div>`);
}

function giftGuestMarkup(gift, registered) {
  return shareShell(`
    <div class="p-5 rounded-[28px] bg-[var(--card)] border border-[var(--hairline)] shadow-[0_12px_34px_rgba(15,23,42,0.08)]">
      <div class="text-[12px] text-[var(--ink-2)]">Someone sent you</div>
      <div class="text-[34px] font-semibold text-[var(--ink-1)] tracking-[-0.03em] mt-1">${(gift.amount || 0).toLocaleString('en-US')} ${escapeText(gift.token)}</div>
      ${gift.note ? `<div class="text-[13px] text-[var(--ink-2)] mt-2">${escapeText(gift.note)}</div>` : ''}
      <button id="claimGiftBtn" class="mt-5 w-full h-[50px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-semibold tap-scale">${registered ? 'Claim' : 'Create a wallet to claim'}</button>
      <p class="mt-3 text-[11.5px] text-[var(--ink-2)] text-center">It lands in your wallet. The link stops working once claimed.</p>
    </div>`);
}

/** The confirmation a guest sees right after paying or claiming. */
function shareSuccess({ label, amount, detail, actions }) {
  return shareShell(`
    <div class="p-6 rounded-[28px] bg-[var(--card)] border border-[var(--hairline)] text-center shadow-[0_12px_34px_rgba(15,23,42,0.08)]">
      <div class="relative mx-auto w-[68px] h-[68px] rounded-full bg-[var(--accent-wash)] border border-[var(--hairline)] flex items-center justify-center pop-spring">
        <div class="w-[46px] h-[46px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] flex items-center justify-center">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        ${shareSparks()}
      </div>
      <div class="mt-4 text-[11.5px] font-semibold tracking-[0.14em] text-[var(--ink-2)] uppercase">${label}</div>
      <div class="mt-1 text-[28px] font-semibold text-[var(--ink-1)] tracking-[-0.03em]">${amount}</div>
      <p class="mt-2 text-[12.5px] text-[var(--ink-2)] leading-[1.5]">${detail}</p>
      <div class="mt-5 flex gap-2.5">${actions}</div>
    </div>`);
}

// The guest page is opened in-app. window.open hands the URL to the system
// browser, where the appassets origin does not exist and localStorage is empty.
let sharePreview = null;
/** The link just created, so the in-app preview does not have to be re-parsed. */
let lastGiftLink = '';

function openSharePreview(kind, code) {
  const shares = window.vantaShares;
  if (!shares) return;
  if (kind === 'gift') {
    sharePreview = shares.readShareLink(lastGiftLink ? new URL(lastGiftLink).search : '');
    if (!sharePreview) return;
  } else {
    sharePreview = { kind: 'pot', code };
  }
  closeSheet();
  renderShareLanding();
}

function closeSharePreview() {
  sharePreview = null;
  const root = document.getElementById('shareLanding');
  if (root) {
    root.classList.add('hidden');
    root.innerHTML = '';
  }
  const app = document.getElementById('walletApp');
  if (app) app.style.visibility = '';
}

function previewBar() {
  return `<button onclick="closeSharePreview()" class="fixed top-4 left-4 z-[210] h-[38px] px-4 rounded-full bg-[var(--surface-2)] text-[13px] font-semibold text-[var(--ink-1)] tap-scale">Back</button>`;
}

/**
 * A guest paying a pot needs a private balance to pay from, and the landing
 * covers the app, so without this the only way out is editing the URL.
 * Hiding keeps the link: reloading it paints the pot again.
 */
function guestBar(registered = false) {
  const action = registered
    ? `<button onclick="hideShareLanding()" class="h-[38px] px-4 rounded-full bg-[var(--surface-2)] text-[13px] font-semibold text-[var(--ink-1)] tap-scale">Wallet</button>`
    : `<button onclick="startRegistration()" class="h-[38px] px-4 rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[13px] font-semibold tap-scale">Get Vanta</button>`;
  return `<div class="fixed top-4 right-4 z-[210] flex gap-2">${action}</div>`;
}

function hideShareLanding() {
  const root = document.getElementById('shareLanding');
  if (root) {
    root.classList.add('hidden');
  }
  const app = document.getElementById('walletApp');
  if (app) app.style.visibility = '';
}

function renderShareLanding() {
  const shares = window.vantaShares;
  if (!shares) return;
  const linked = shares.readShareLink(location.search);
  const view = sharePreview || linked;
  if (!view) return;

  const root = document.getElementById('shareLanding');
  if (!root) return;
  root.classList.remove('hidden');
  const app = document.getElementById('walletApp');
  if (app) app.style.visibility = 'hidden';

  const registered = registeredOnVanta();
  const back = sharePreview ? previewBar() : guestBar(registered);

  if (view.kind === 'pot') {
    const stored = view.code ? readStore(POTS_KEY)[view.code] : null;
    const pot = stored || (view.owner ? view : null);
    root.innerHTML = back + (pot
      ? potGuestMarkup(pot, registered)
      : shareMissing('This pot link is incomplete. Ask the host for a new one.'));
    if (pot) connectPotCard(pot, registered);
    return;
  }

  root.innerHTML = back + giftGuestMarkup(view, registered);
  const claimBtn = document.getElementById('claimGiftBtn');
  if (claimBtn) claimBtn.onclick = () => (registered ? claimGift(view) : startRegistration());
}

/** One-tap chips plus the live fiat estimate on the guest pot card. */
function connectPotCard(pot, registered) {
  const input = document.getElementById('potGiveAmount');
  const estimate = document.getElementById('potGiveUsd');
  const paintEstimate = () => {
    if (!estimate) return;
    const rate = walletState.tokens[pot.token]?.usdRate || 0;
    const amount = parseFloat(input?.value || '');
    estimate.textContent = rate > 0 && amount > 0
      ? `≈ $${(amount * rate).toFixed(2)}`
      : '';
  };
  if (input) {
    input.addEventListener('input', paintEstimate);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') giveToPot(pot, registered);
    });
  }
  document.querySelectorAll('[data-pot-chip]').forEach((chip) => {
    chip.addEventListener('click', () => {
      if (!input) return;
      input.value = chip.dataset.potChip;
      paintEstimate();
    });
  });
  const button = document.getElementById('potGiveBtn');
  if (button) {
    button.addEventListener('click', () => {
      if (registered) giveToPot(pot, registered);
      else startRegistration();
    });
  }
  paintEstimate();
}

function paintPotAdded(pot, amount) {
  const root = document.getElementById('shareLanding');
  if (!root) return;
  root.innerHTML = (sharePreview ? previewBar() : guestBar(true)) + shareSuccess({
    label: 'Added to the pot',
    amount: `${amount.toLocaleString('en-US')} ${escapeText(pot.token)}`,
    detail: 'The host can see the pot grow, never who gave or from which wallet.',
    actions: `
      <button onclick="renderShareLanding()" class="flex-1 h-[46px] rounded-full border border-[var(--hairline)] bg-[var(--card)] text-[13.5px] font-semibold text-[var(--ink-1)] tap-scale">Add more</button>
      <button onclick="copyTextValue(location.href, 'Link copied')" class="flex-1 h-[46px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[13.5px] font-semibold tap-scale">Copy link</button>`
  });
}

async function giveToPot(pot, registered = registeredOnVanta()) {
  if (!registered) {
    startRegistration();
    return;
  }
  const input = document.getElementById('potGiveAmount');
  const amount = parseFloat(input ? input.value : '');
  if (!(amount > 0)) {
    if (input) input.focus();
    showToast('Enter an amount');
    return;
  }
  const engine = window.vantaEngine;
  if (!engine?.send) {
    showToast('The privacy engine is not ready');
    return;
  }
  if (!pot?.owner) {
    showToast('This pot link is incomplete');
    return;
  }
  const btn = document.getElementById('potGiveBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Adding…';
  }
  try {
    await engine.send({ recipient: pot.owner, symbol: pot.token, amount });
    paintPotAdded(pot, amount);
  } catch (err) {
    showToast(err?.message || 'Could not add to the pot');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Add to pot';
    }
  }
}

async function claimGift(gift) {
  const engine = window.vantaEngine;
  const recipient = window.vantaWalletAddress;
  if (!engine?.withdrawFromShare || !recipient) {
    showToast('Open this link in Vanta with a wallet to claim');
    return;
  }
  if (!gift?.seed || !(gift.amount > 0)) {
    showToast('This gift link is incomplete');
    return;
  }
  const btn = document.getElementById('claimGiftBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Claiming…';
  }
  try {
    await engine.withdrawFromShare({
      kind: 'gift',
      claim: gift.seed,
      symbol: gift.token,
      amount: gift.amount,
      recipient
    });
    forgetSpentGift();
    document.getElementById('shareLanding').innerHTML = shareSuccess({
      label: 'Claimed',
      amount: `${gift.amount.toLocaleString('en-US')} ${escapeText(gift.token)}`,
      detail: 'It is on its way to your wallet. The link no longer holds anything.',
      actions: `<button onclick="hideShareLanding()" class="flex-1 h-[46px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[13.5px] font-semibold tap-scale">Open my wallet</button>`
    });
  } catch (err) {
    showToast(err?.message || 'Could not claim the gift');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Claim';
    }
  }
}

// -------------------------------------------------------------------------
// SOUND PREFERENCE
// -------------------------------------------------------------------------

function soundEnabled() {
  try {
    return localStorage.getItem('vanta-sound') !== 'off';
  } catch (err) {
    return true;
  }
}

function syncSoundSwitch() {
  const btn = document.getElementById('soundSwitch');
  if (!btn) return;
  const on = soundEnabled();
  btn.classList.toggle('justify-end', on);
  btn.classList.toggle('justify-start', !on);
  btn.classList.toggle('bg-[var(--solid)]', on);
  btn.classList.toggle('bg-[var(--track-off)]', !on);
  btn.setAttribute('aria-checked', String(on));
}

// Sweeping without a tap. The signature is produced on device by the engine in
// both cases; this setting only decides whether it happens when money arrives or
// when the user presses Sweep. A failed sweep leaves the pill in place to retry.
function autoSweepEnabled() {
  try {
    return localStorage.getItem(AUTO_SWEEP_KEY) === 'on';
  } catch (err) {
    return false;
  }
}

function paintAutoSweepSwitch(btn, on) {
  btn.classList.toggle('justify-end', on);
  btn.classList.toggle('justify-start', !on);
  btn.classList.toggle('bg-[var(--solid)]', on);
  btn.classList.toggle('bg-[var(--track-off)]', !on);
  btn.setAttribute('aria-checked', String(on));
}

function syncAutoSweepSwitch() {
  const btn = document.getElementById('autoSweepSwitch');
  if (btn) paintAutoSweepSwitch(btn, autoSweepEnabled());
}

function toggleAutoSweep(btn) {
  const on = !btn.classList.contains('justify-end');
  paintAutoSweepSwitch(btn, on);
  try {
    localStorage.setItem(AUTO_SWEEP_KEY, on ? 'on' : 'off');
  } catch (err) {
    // Best effort: the switch still reflects this session.
  }
  showToast(on ? 'Incoming money sweeps itself' : 'Sweep stays manual');
  if (on) maybeAutoSweep();
}

function maybeAutoSweep() {
  if (!autoSweepEnabled()) return;
  const inc = walletState.pendingIncoming;
  if (!inc || !inc.active || isSweepingIncoming) return;
  // A record saved for a different wallet on this device is not this wallet's
  // arrival. The deposit check clears it; sweeping it would only fail.
  if (inc.address && walletState.fullAddress && inc.address !== walletState.fullAddress) return;
  engineReady()
    .then(() => executeIncomingSweep())
    .catch((err) => {
      console.warn('[vanta] auto-sweep could not start:', err?.message || err);
    });
}

function toggleSound(btn) {
  toggleSwitch(btn);
  const on = btn.classList.contains('justify-end');
  btn.setAttribute('aria-checked', String(on));
  try {
    localStorage.setItem('vanta-sound', on ? 'on' : 'off');
  } catch (err) {
    // Preference is best effort; the toggle still works for this session.
  }
  showToast(on ? 'Sound effects on' : 'Sound effects off');
}

// -------------------------------------------------------------------------
// PUSH NOTIFICATIONS
// -------------------------------------------------------------------------
// iOS delivers Web Push only to a Home Screen web app, and only after a tap
// grants permission. Every path here is gated on both.
const PUSH_ENDPOINT = 'https://br-curly-cloud-bduy1hb0-push.compute.c-8.us-east-2.aws.neon.tech';
const PUSH_KEY = 'vanta-push-on';

let pushConfig = null;
let pushBusy = false;

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function pushStandalone() {
  return window.navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

function pushEnabled() {
  try {
    return localStorage.getItem(PUSH_KEY) === 'on';
  } catch (err) {
    return false;
  }
}

function paintPushSwitch(btn, on) {
  btn.classList.toggle('justify-end', on);
  btn.classList.toggle('justify-start', !on);
  btn.classList.toggle('bg-[var(--solid)]', on);
  btn.classList.toggle('bg-[var(--track-off)]', !on);
  btn.setAttribute('aria-checked', String(on));
}

function syncPushSwitch() {
  const btn = document.getElementById('pushSwitch');
  const hint = document.getElementById('pushHint');
  const on = pushEnabled() && pushSupported() && Notification.permission === 'granted';
  if (btn) paintPushSwitch(btn, on);
  if (!hint) return;
  if (!pushSupported()) hint.textContent = 'This browser cannot show alerts.';
  else if (!pushStandalone()) hint.textContent = 'On iPhone, add Vanta to your Home Screen first, then open it from there.';
  else if (on) hint.textContent = 'On. We will tell you when money arrives.';
  else hint.textContent = 'Alerts when money arrives.';
}

async function loadPushConfig() {
  if (pushConfig?.vapidPublicKey) return pushConfig;
  const res = await fetch(`${PUSH_ENDPOINT}/config`);
  if (!res.ok) throw new Error(`config ${res.status}`);
  pushConfig = await res.json();
  if (typeof pushConfig.vapidPublicKey !== 'string') throw new Error('config missing key');
  return pushConfig;
}

function urlBase64ToUint8Array(value) {
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

// A wallet has two identities: the public address that receives deposits, and
// the shielded owner address a private send is addressed to. The same device
// has to be registered under both, or an alert sent to one of them is
// delivered to nobody.
function pushAddresses() {
  const addresses = [walletState.fullAddress, privateOwnerAddress()];
  return [...new Set(addresses.filter((value) => typeof value === 'string' && value.length > 0))];
}

async function subscribePush(subscription) {
  const addresses = pushAddresses();
  if (!addresses.length) throw new Error('no wallet address');
  const proof = window.vantaProof;
  let registered = 0;
  for (const address of addresses) {
    const ts = Date.now();
    const sig = proof?.signForAddress
      ? await proof.signForAddress(address, `vanta-push:${address}:${ts}`)
      : null;
    // The service only accepts an address this device can prove, so an address
    // held by a wallet in another app is skipped rather than registered blind.
    if (!sig) continue;
    const res = await fetch(`${PUSH_ENDPOINT}/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address, subscription, ts, sig }),
    });
    if (!res.ok) throw new Error(`subscribe ${res.status}`);
    registered += 1;
  }
  if (!registered) throw new Error('Alerts need the in-wallet key');
}

// Repairs a device that subscribed before both addresses were registered,
// without asking for the permission again.
async function syncPushSubscription() {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;
  await subscribePush(subscription);
  localStorage.setItem(PUSH_KEY, 'on');
  return true;
}

async function enablePush() {
  // Permission has to be requested inside the tap, before any await, or iOS
  // ignores it and there is no second chance.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    showToast('Notifications stay off');
    return;
  }
  const config = await loadPushConfig();
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(config.vapidPublicKey),
  });
  await subscribePush(subscription);
  localStorage.setItem(PUSH_KEY, 'on');
  showToast('Alerts on. We will tell you when money arrives.');
}

async function disablePush() {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    fetch(`${PUSH_ENDPOINT}/unsubscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => {});
    await subscription.unsubscribe();
  }
  localStorage.setItem(PUSH_KEY, 'off');
  showToast('Alerts off');
}

async function togglePush(btn) {
  if (pushBusy) return;
  if (!pushSupported()) {
    showToast('This browser cannot show alerts');
    return;
  }
  if (!pushStandalone()) {
    showToast('Add Vanta to your Home Screen, then open it from there');
    return;
  }
  pushBusy = true;
  try {
    if (pushEnabled()) await disablePush();
    else await enablePush();
  } catch (err) {
    console.warn('[vanta] push toggle failed:', err?.message || err);
    showToast(err?.message || 'Could not change alerts');
  } finally {
    pushBusy = false;
    syncPushSwitch();
  }
}

// The notification says what arrived, so the price is read from the same
// snapshot the balance card paints. A token without a price is named without
// a dollar figure rather than given a made-up one.
function inboundUsd(note) {
  const rate = note.symbol === 'SOL'
    ? (window.vantaPortfolio?.solPriceUsd || walletState.tokens.SOL?.usdRate || 0)
    : (walletState.tokens[note.symbol]?.usdRate || 0);
  return rate > 0 ? Number((Number(note.amount) * rate).toFixed(2)) : null;
}

function inboundItems(notes) {
  return notes.slice(0, 4).map((note) => ({
    amount: Number(note.amount),
    symbol: note.symbol,
    usd: inboundUsd(note),
  }));
}

// The recipient's watcher can only read public state, so the sender tells it
// after a successful send. A private transfer never changes a public balance.
function notifyRecipient(address, money) {
  if (typeof address !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return;
  fetch(`${PUSH_ENDPOINT}/notify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address, items: money ? [money] : [] }),
  }).catch(() => {});
}

// A sender that was closed, on an older build, or off the network leaves the
// recipient with no alert. The device finds those notes itself on the next
// indexer sync, so it announces them here. Its own subscription is skipped,
// since the toast below already says it, and the other devices still get a push.
async function notifyIncoming(address, items) {
  if (typeof address !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return;
  let skip = '';
  try {
    const registration = await navigator.serviceWorker?.getRegistration?.();
    const subscription = await registration?.pushManager?.getSubscription?.();
    skip = subscription?.endpoint || '';
  } catch (err) {
    console.warn('[vanta] could not read the push endpoint:', err?.message || err);
  }
  fetch(`${PUSH_ENDPOINT}/notify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(skip ? { address, skip, items } : { address, items }),
  }).catch(() => {});
}

function announceInboundNotes() {
  const notes = window.vantaEngine?.takeInbound?.() || [];
  if (!notes.length) return;
  const items = inboundItems(notes);
  for (const item of items) {
    const amount = item.amount.toLocaleString('en-US', { maximumFractionDigits: 4 });
    const usd = item.usd ? ` ($${item.usd.toFixed(2)})` : '';
    showToast(`${amount} ${item.symbol}${usd} arrived privately`);
  }
  notifyIncoming(walletState.fullAddress, items);
}


 function openTokenPicker(side) {
 const backdrop = document.getElementById('sheetBackdrop');
 const tokenKeys = Object.keys(walletState.tokens);
 document.getElementById('sheetBody').innerHTML = `
 <div>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] text-center mb-3">Token</h3>
 <div class="flex flex-col gap-2">
 ${tokenKeys.map(key => {
 const t = walletState.tokens[key];
 return `
 <button onclick="pickSwapToken('${side}', '${key}')" class="w-full p-3 rounded-[20px] hover:bg-[var(--surface-2)] flex items-center justify-between tap-scale">
 <div class="flex items-center gap-3">
 <div class="w-10 h-10 rounded-full flex items-center justify-center ${t.bg === 'holo-orb' ? 'holo-orb' : ''}" style="background-color:${t.bg === 'holo-orb' ? '' : t.bg}">
 ${t.iconHtml}
 </div>
 <div class="text-left">
 <div class="text-[15px] font-semibold text-[var(--ink-1)]">${t.name}</div>
 <div class="text-[12px] text-[var(--ink-2)]">${t.symbol}</div>
 </div>
 </div>
 <span class="text-[14px] font-semibold text-[var(--ink-1)]">${t.balance}</span>
 </button>
 `;
 }).join('')}
 </div>
 </div>
 `;
 backdrop.classList.add('open');
 }

 function pickSwapToken(side, symbol) {
 if (side === 'pay') {
 if (walletState.swapReceive === symbol) walletState.swapReceive = walletState.swapPay;
 walletState.swapPay = symbol;
 } else {
 if (walletState.swapPay === symbol) walletState.swapPay = walletState.swapReceive;
 walletState.swapReceive = symbol;
 }
 renderSwapUI(false);
 closeSheet();
 }


 function selectWalletAccount(addr, fullAddr) {
 walletState.address = addr;
 walletState.fullAddress = fullAddr;
 walletState.walletName = identityLabel();
 renderWalletIdentity();
 closeSheet();
 showToast(`Switched to ${identityLabel()}`);
 }

 function copyTextValue(val, msg) {
 const el = document.createElement('textarea');
 el.value = val;
 document.body.appendChild(el);
 el.select();
 document.execCommand('copy');
 document.body.removeChild(el);
 showToast(msg || 'Copied');
 }

 function shareOrCopyUrl(url) {
 if (navigator.share) {
 navigator.share({ title: 'Vanta Address', url }).catch(() => {});
 return;
 }
 copyTextValue(url, 'Share link copied');
 }

 function copyAddress() {
 copyTextValue(walletState.fullAddress, 'Address copied');
 }

 // -----------------------------------------------------------------------
 // BACKUP: THE DEVICE IS THE WALLET, SO THIS IS THE ONLY WAY OUT
 // backup.js encrypts the session key, the derived shielded identity and the
 // note snapshot under a passphrase. Nothing is written anywhere else.
 // -----------------------------------------------------------------------
 function whenReady(flag, eventName, prop, label) {
   if (window[prop]) return Promise.resolve(window[prop]);
   if (window[flag]) return Promise.reject(window[flag]);
   return new Promise((resolve, reject) => {
     window.addEventListener(eventName, () => {
       if (window[prop]) resolve(window[prop]);
       else reject(window[flag] || new Error(`${label} did not load`));
     }, { once: true });
   });
 }

 const identityReady = () => whenReady('vantaIdentityError', 'vanta-identity-ready', 'vantaIdentity', 'The key module');
 const createBackupReady = () => whenReady('vantaBackupError', 'vanta-backup-ready', 'vantaCreateBackup', 'The backup module');
 const engineReady = () => whenReady('vantaEngineError', 'vanta-engine-ready', 'vantaEngine', 'The privacy engine');
 const namesReady = () => whenReady('vantaNamesError', 'vanta-names-ready', 'vantaNames', 'The handle registry');
 function openBackupSheet() {
 const backdrop = document.getElementById('sheetBackdrop');
 const body = document.getElementById('sheetBody');
 body.scrollTop = 0;
 body.innerHTML = `
 <div>
 <div class="flex items-center justify-between mb-3">
 <span class="w-[32px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Backup</h3>
 <button onclick="closeSheet()" aria-label="Close Backup" class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>
 <p class="text-[12.5px] text-[var(--ink-2)] text-center">
 This device holds the only copy of your key. The backup is encrypted with a passphrase you choose, and the text cannot be opened without it.
 </p>
 <div class="mt-4 rounded-[22px] bg-[var(--surface-2)] border border-[var(--hairline)] p-3.5">
 <input id="backupPassphrase" type="password" autocomplete="new-password" placeholder="Passphrase (8 characters or more)"
 class="w-full bg-transparent text-[14px] text-[var(--ink-1)] placeholder-[#52525b] outline-none" />
 </div>
 <button onclick="createBackupNow()" class="mt-4 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-medium tap-scale">
 Create backup
 </button>
 <div id="backupResult" class="mt-3 hidden"></div>
 </div>
 `;
 backdrop.classList.add('open');
 }

 async function createBackupNow() {
 const result = document.getElementById('backupResult');
 const passphrase = document.getElementById('backupPassphrase')?.value || '';
 result.classList.remove('hidden');
 result.textContent = 'Encrypting…';
 try {
 const createBackup = await createBackupReady();
 const out = await createBackup(passphrase);
 if (!out.ok) {
 result.textContent = out.error;
 return;
 }
 result.innerHTML = '';
 const note = document.createElement('div');
 note.className = 'text-[11.5px] font-medium text-[var(--ink-2)]';
 note.textContent = `Covers: ${out.items.join(', ')}`;
 const area = document.createElement('textarea');
 area.readOnly = true;
 area.rows = 3;
 area.value = out.text;
 area.className = 'mt-2 w-full rounded-[16px] bg-[var(--surface-2)] border border-[var(--hairline)] p-2.5 text-[11px] font-mono text-[var(--ink-1)] outline-none resize-none';
 const copy = document.createElement('button');
 copy.className = 'mt-2 h-[38px] w-full rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[12.5px] font-semibold tap-scale';
 copy.textContent = 'Copy backup';
 copy.onclick = () => copyTextValue(area.value, 'Backup copied');
 result.append(note, area, copy);
 } catch (err) {
 result.textContent = err?.message || 'Could not build the backup';
 }
 }

 function toggleSwitch(btn) {
 const isOn = btn.classList.contains('justify-end');
 if (isOn) {
 btn.classList.remove('justify-end', 'bg-[var(--solid)]');
 btn.classList.add('justify-start', 'bg-[var(--track-off)]');
 } else {
 btn.classList.remove('justify-start', 'bg-[var(--track-off)]');
 btn.classList.add('justify-end', 'bg-[var(--solid)]');
 }
 }

 function syncBiometricSwitch() {
 const btn = document.getElementById('biometricSwitch');
 const hint = document.getElementById('biometricHint');
 const available = Boolean(window.vantaBiometrics && window.vantaBiometrics.available);
 if (btn) {
 btn.classList.toggle('justify-end', available);
 btn.classList.toggle('justify-start', !available);
 btn.classList.toggle('bg-[var(--solid)]', available);
 btn.classList.toggle('bg-[var(--track-off)]', !available);
 btn.setAttribute('aria-checked', String(available));
 }
 if (hint) {
 hint.textContent = available
 ? 'Asks for your fingerprint or face before a sweep.'
 : 'Not available in this build. The Android app asks for the device biometric.';
 }
 }

 function toggleBiometric() {
 const available = Boolean(window.vantaBiometrics && window.vantaBiometrics.available);
 // There is no off switch where the gate exists: the key lives on the device,
 // so the confirmation is the only thing between an unlocked phone and a spend.
 showToast(available ? 'Biometric sign-in is on for moves' : 'Biometric sign-in needs the Android app');
 syncBiometricSwitch();
 }

 async function resyncWallet() {
 showToast('Checking the chain…');
 try { await window.vantaEngine?.sync?.(); } catch (err) {}
 await window.vantaRefreshPortfolio?.();
 }

 function syncThemeSwitch() {
 const btn = document.getElementById('darkModeSwitch');
 if (!btn) return;
 const isDark = document.documentElement.dataset.theme === 'dark';
 btn.classList.toggle('justify-end', isDark);
 btn.classList.toggle('justify-start', !isDark);
 btn.classList.toggle('bg-[var(--solid)]', isDark);
 btn.classList.toggle('bg-[var(--track-off)]', !isDark);
 btn.setAttribute('aria-checked', String(isDark));
 }

 function toggleDarkMode() {
 const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
 document.documentElement.dataset.theme = next;
 try { localStorage.setItem('vanta-theme', next); } catch (e) {}
 syncThemeSwitch();
 showToast(next === 'dark' ? 'Dark mode on' : 'Light mode on');
 }

 function closeSheet(e) {
 if (e && e.target !== document.getElementById('sheetBackdrop')) return;
 document.getElementById('sheetBackdrop').classList.remove('open');
 }

 const carousel = document.getElementById('tokenCarousel');
 let isDown = false, startXCarousel, scrollLeftCarousel;
 carousel.addEventListener('mousedown', e => {
 isDown = true;
 startXCarousel = e.pageX - carousel.offsetLeft;
 scrollLeftCarousel = carousel.scrollLeft;
 });
 carousel.addEventListener('mouseleave', () => { isDown = false; });
 carousel.addEventListener('mouseup', () => { isDown = false; });
 carousel.addEventListener('mousemove', e => {
 if (!isDown) return;
 e.preventDefault();
 const x = e.pageX - carousel.offsetLeft;
 carousel.scrollLeft = scrollLeftCarousel - (x - startXCarousel) * 1.4;
 });

 // -----------------------------------------------------------------------
 // VANTA .VANTA HANDLE REGISTRY
 // -----------------------------------------------------------------------
 const VANTA_NAMES_KEY = 'vanta-names';
 // Mirrors relayer/db.js RESERVED_NAMES. The server still has the final word; this
 // only saves a round trip for names it will always reject.
 const RESERVED_HANDLES = new Set([
 'vanta', 'admin', 'support', 'help', 'team', 'official', 'staff',
 'root', 'api', 'www', 'app',
 'helius', 'solana', 'seeker', 'phantom', 'solflare', 'backpack', 'jupiter', 'sumsub'
 ]);
 const SUGGESTED_HANDLES = ['vaultprime', 'shadow01', 'maxx', 'ghostnode'];

 let claimCheckTimer = null;
 let claimStepState = {
 raw: '',
 status: 'idle',
 message: '2–20 letters, numbers, or hyphens',
 claiming: false
 };

 function loadVantaNames() {
 try {
 const parsed = JSON.parse(localStorage.getItem(VANTA_NAMES_KEY) || '{}');
 return parsed && typeof parsed === 'object' ? parsed : {};
 } catch (e) {
 return {};
 }
 }

 // A handle is bound to X, the shielded identity, not to the public wallet.
 // The registry resolves `name.vanta` → the identity that owns the pool notes,
 // so that is the only key worth caching a handle against. Deriving it needs no
 // network: it is the same seed the engine uses for `xAddress`.
 function privateOwnerAddress() {
 if (walletState.privateAddress) return walletState.privateAddress;
 const identity = window.vantaIdentity;
 const wallet = identity?.currentWallet?.() || null;
 if (!wallet) return '';
 try {
 walletState.privateAddress = identity.ensureShieldedIdentity(wallet)?.publicKey || '';
 } catch (err) {
 console.warn('[vanta] could not derive the private identity:', err?.message || err);
 walletState.privateAddress = '';
 }
 return walletState.privateAddress;
 }

 function cacheClaimedHandle(owner, handle) {
 const store = loadVantaNames();
 store[owner] = handle;
 try { localStorage.setItem(VANTA_NAMES_KEY, JSON.stringify(store)); } catch (e) {}
 }

 function getClaimedHandle(addr = privateOwnerAddress()) {
 if (!addr) return '';
 return loadVantaNames()[addr] || '';
 }

 /**
 * Ask the relayer whether `name.vanta` can be claimed. The registry is
 * authoritative: the local map only knows what this device claimed, so using it
 * as the answer would tell two users the same name is free.
 * Never throws; returns { available, reason, error }.
 */
 async function checkVantaNameAvailability(cleanName) {
 try {
 const names = await namesReady();
 const result = await names.checkName(cleanName);
 if (result.unreachable) return { available: false, error: 'Handle registry unreachable' };
 if (result.configured === false) return { available: false, error: 'Handle registry is not configured' };
 if (!result.available) return { available: false, reason: result.reason };
 return { available: true };
 } catch (err) {
 return { available: false, error: err?.message || 'Handle registry unavailable' };
 }
 }

 function shortAddrFor(fullAddr) {
 if (!fullAddr || fullAddr.length < 11) return fullAddr || walletState.address;
 return `${fullAddr.slice(0, 6)}…${fullAddr.slice(-4)}`;
 }

 function identityLabel() {
 // Only a handle the registry knows: the name picked during onboarding is a
 // local preference, and showing it here would promise a name that resolves
 // to nothing.
 return getClaimedHandle() || shortAddrFor(walletState.fullAddress);
 }


 function escapeText(value) {
 return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
 }

 // Only https is a receipt link. A javascript: or data: href would run in the
 // app's origin when tapped.
 function safeExplorerUrl(value) {
 try {
 const url = new URL(String(value || ''));
 return url.protocol === 'https:' ? url.href : 'https://solscan.io';
 } catch {
 return 'https://solscan.io';
 }
 }

 // -----------------------------------------------------------------------
 // PROFILE AVATAR: PHOTO UPLOAD, VANTA GHOST PACKET + COLOR, OR COLOR SWATCH
 // -----------------------------------------------------------------------
 const AVATAR_KEY = 'vanta-wallet-avatars';
 const DEFAULT_AVATAR_SRC = './assets/avatar.svg';
 const AVATAR_COLORS = [
 { id: 'violet', from: '#7C3AED', to: '#2A1B5E', label: 'Vanta Violet' },
 { id: 'emerald', from: '#10B981', to: '#064E3B', label: 'Emerald' },
 { id: 'coral', from: '#F25C54', to: '#7F1D1D', label: 'Coral' },
 { id: 'amber', from: '#F59E0B', to: '#78350F', label: 'Amber' },
 { id: 'cobalt', from: '#3B82F6', to: '#1E3A8A', label: 'Cobalt' },
 { id: 'obsidian', from: '#3F3F46', to: '#18181B', label: 'Obsidian' }
 ];

 const VANTA_GHOST_DEFS = `
    <defs>
      <radialGradient id="vgShadow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#000000" stop-opacity="0.34"/>
        <stop offset="65%" stop-color="#000000" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="vgBody3D" cx="34%" cy="24%" r="74%" fx="28%" fy="20%">
        <stop offset="0%" stop-color="#FFFFFF"/>
        <stop offset="48%" stop-color="#F6F7FB"/>
        <stop offset="82%" stop-color="#DCE1EE"/>
        <stop offset="100%" stop-color="#B8C1D6"/>
      </radialGradient>
      <radialGradient id="vgBodyWarm3D" cx="34%" cy="24%" r="74%" fx="28%" fy="20%">
        <stop offset="0%" stop-color="#FFFFFF"/>
        <stop offset="50%" stop-color="#FFFDF7"/>
        <stop offset="84%" stop-color="#E6E1D6"/>
        <stop offset="100%" stop-color="#C4BDB0"/>
      </radialGradient>
      <linearGradient id="vgRimTop" x1="0%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98"/>
        <stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.45"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="vgTailAO" x1="50%" y1="0%" x2="50%" y2="100%">
        <stop offset="0%" stop-color="#94A3B8" stop-opacity="0"/>
        <stop offset="100%" stop-color="#64748B" stop-opacity="0.38"/>
      </linearGradient>
      <radialGradient id="vgEye3D" cx="38%" cy="32%" r="68%">
        <stop offset="0%" stop-color="#3B3B46"/>
        <stop offset="55%" stop-color="#18181D"/>
        <stop offset="100%" stop-color="#09090B"/>
      </radialGradient>
      <radialGradient id="vgBlush" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#FF7A90" stop-opacity="0.52"/>
        <stop offset="65%" stop-color="#FF8FA3" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#FF8FA3" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="vgGold3D" x1="15%" y1="0%" x2="85%" y2="100%">
        <stop offset="0%" stop-color="#FFF3B0"/>
        <stop offset="32%" stop-color="#FCD34D"/>
        <stop offset="72%" stop-color="#F59E0B"/>
        <stop offset="100%" stop-color="#B45309"/>
      </linearGradient>
      <linearGradient id="vgVisorGlass" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#7DD3FC"/>
        <stop offset="42%" stop-color="#0EA5E9"/>
        <stop offset="85%" stop-color="#1D4ED8"/>
        <stop offset="100%" stop-color="#1E1B4B"/>
      </linearGradient>
      <linearGradient id="vgVisorFrame" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#3F3F46"/>
        <stop offset="50%" stop-color="#18181B"/>
        <stop offset="100%" stop-color="#09090B"/>
      </linearGradient>
      <linearGradient id="vgCrimson3D" x1="20%" y1="0%" x2="80%" y2="100%">
        <stop offset="0%" stop-color="#FCA5A5"/>
        <stop offset="35%" stop-color="#EF4444"/>
        <stop offset="80%" stop-color="#B91C1C"/>
        <stop offset="100%" stop-color="#7F1D1D"/>
      </linearGradient>
      <radialGradient id="vgGlassDome" cx="32%" cy="24%" r="72%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.65"/>
        <stop offset="35%" stop-color="#BAE6FD" stop-opacity="0.24"/>
        <stop offset="78%" stop-color="#38BDF8" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="#E0F2FE" stop-opacity="0.55"/>
      </radialGradient>
      <radialGradient id="vgVioletGlow" cx="40%" cy="35%" r="65%">
        <stop offset="0%" stop-color="#EDE9FE"/>
        <stop offset="45%" stop-color="#A78BFA"/>
        <stop offset="100%" stop-color="#6D28D9"/>
      </radialGradient>
      <filter id="vgDrop3D" x="-20%" y="-20%" width="140%" height="145%">
        <feDropShadow dx="0" dy="1.8" stdDeviation="1.4" flood-color="#090D16" flood-opacity="0.28"/>
      </filter>
    </defs>
  `;

 const VG_BODY_PATH = "M9.8 19.6C9.8 13.3 14.3 8.8 20 8.8C25.7 8.8 30.2 13.3 30.2 19.6V31.3C30.2 32.7 28.6 33.5 27.5 32.6L25.1 30.7C24.4 30.2 23.5 30.2 22.8 30.7L20.9 32.4C20.4 32.9 19.6 32.9 19.1 32.4L17.2 30.7C16.5 30.2 15.6 30.2 14.9 30.7L12.5 32.6C11.4 33.5 9.8 32.7 9.8 31.3V19.6Z";

 const VANTA_GHOSTS = [
    {
      id: 'phantom',
      label: 'Classic Phantom',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <ellipse cx="9.6" cy="22.4" rx="2.3" ry="3.2" transform="rotate(-22 9.6 22.4)" fill="url(#vgBody3D)"/>
          <ellipse cx="30.4" cy="22.4" rx="2.3" ry="3.2" transform="rotate(22 30.4 22.4)" fill="url(#vgBody3D)"/>
          <path d="M12.6 15.6C13.8 12.6 16.6 10.7 20 10.6" stroke="url(#vgRimTop)" stroke-width="1.9" stroke-linecap="round"/>
          <ellipse cx="14.2" cy="13.4" rx="1.6" ry="0.9" transform="rotate(-32 14.2 13.4)" fill="#FFFFFF" fill-opacity="0.9"/>
        </g>
        <ellipse cx="13.4" cy="21.8" rx="2.2" ry="1.4" fill="url(#vgBlush)"/>
        <ellipse cx="26.6" cy="21.8" rx="2.2" ry="1.4" fill="url(#vgBlush)"/>
        <ellipse cx="16.5" cy="18.9" rx="2.05" ry="2.35" fill="url(#vgEye3D)"/>
        <ellipse cx="23.5" cy="18.9" rx="2.05" ry="2.35" fill="url(#vgEye3D)"/>
        <circle cx="17.2" cy="18.0" r="0.78" fill="#FFFFFF"/>
        <circle cx="15.8" cy="19.6" r="0.38" fill="#FFFFFF" fill-opacity="0.7"/>
        <circle cx="24.2" cy="18.0" r="0.78" fill="#FFFFFF"/>
        <circle cx="22.8" cy="19.6" r="0.38" fill="#FFFFFF" fill-opacity="0.7"/>
        <ellipse cx="20" cy="23.4" rx="1.8" ry="2.2" fill="url(#vgEye3D)"/>
        <ellipse cx="20" cy="24.1" rx="1.0" ry="0.8" fill="#FB7185" fill-opacity="0.65"/>
      `
    },
    {
      id: 'visor',
      label: 'Cyber Visor',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M12.6 15.2C13.9 12.4 16.7 10.6 20 10.6" stroke="url(#vgRimTop)" stroke-width="1.8" stroke-linecap="round"/>
          <rect x="10.4" y="15.4" width="19.2" height="6.8" rx="3.4" fill="url(#vgVisorFrame)"/>
          <rect x="11.6" y="16.5" width="16.8" height="4.6" rx="2.3" fill="url(#vgVisorGlass)"/>
          <path d="M13.4 17.7H23.2" stroke="#FFFFFF" stroke-width="1.25" stroke-linecap="round" stroke-opacity="0.9"/>
          <circle cx="25.6" cy="17.7" r="0.65" fill="#FFFFFF" fill-opacity="0.85"/>
        </g>
        <path d="M18.2 24.8C19.5 25.6 21.2 25.4 22.2 24.5" stroke="#475569" stroke-width="1.55" stroke-linecap="round" fill="none"/>
      `
    },
    {
      id: 'crown',
      label: 'Sovereign Crown',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBodyWarm3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M12.4 16.2C13.3 14.0 15.0 12.4 17.2 11.6" stroke="url(#vgRimTop)" stroke-width="1.6" stroke-linecap="round"/>
          <path d="M13.6 10.6L14.5 5.6L17.6 8.3L20 4.5L22.4 8.3L25.5 5.6L26.4 10.6Z" fill="url(#vgGold3D)" stroke="#92400E" stroke-width="0.55" stroke-linejoin="round"/>
          <rect x="13.6" y="9.8" width="12.8" height="2.2" rx="1.1" fill="url(#vgGold3D)"/>
          <circle cx="20" cy="10.9" r="0.85" fill="#EF4444"/>
          <circle cx="16.4" cy="10.9" r="0.65" fill="#38BDF8"/>
          <circle cx="23.6" cy="10.9" r="0.65" fill="#10B981"/>
        </g>
        <ellipse cx="16.5" cy="19.3" rx="2.0" ry="2.25" fill="url(#vgEye3D)"/>
        <ellipse cx="23.5" cy="19.3" rx="2.0" ry="2.25" fill="url(#vgEye3D)"/>
        <circle cx="17.2" cy="18.4" r="0.75" fill="#FFFFFF"/>
        <circle cx="24.2" cy="18.4" r="0.75" fill="#FFFFFF"/>
        <path d="M17.8 23.8C18.9 25.0 21.1 25.0 22.2 23.8" stroke="#1E293B" stroke-width="1.6" stroke-linecap="round" fill="none"/>
      `
    },
    {
      id: 'astro',
      label: 'Void Astronaut',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.8" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <circle cx="20" cy="18.8" r="10.6" fill="url(#vgGlassDome)" stroke="#E2E8F0" stroke-width="1.25"/>
          <path d="M12.6 13.6C14.3 11.1 17.1 9.8 20.2 9.8" stroke="#FFFFFF" stroke-width="1.9" stroke-linecap="round" stroke-opacity="0.92"/>
          <rect x="13.2" y="25.6" width="13.6" height="2.6" rx="1.3" fill="#CBD5E1" stroke="#94A3B8" stroke-width="0.5"/>
          <circle cx="16.6" cy="26.9" r="0.65" fill="#10B981"/>
          <circle cx="20" cy="26.9" r="0.65" fill="#38BDF8"/>
          <circle cx="23.4" cy="26.9" r="0.65" fill="#F59E0B"/>
        </g>
        <ellipse cx="16.6" cy="18.8" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <ellipse cx="23.4" cy="18.8" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <circle cx="17.3" cy="18.0" r="0.75" fill="#FFFFFF"/>
        <circle cx="24.1" cy="18.0" r="0.75" fill="#FFFFFF"/>
        <circle cx="20" cy="22.4" r="1.25" fill="url(#vgEye3D)"/>
      `
    },
    {
      id: 'ninja',
      label: 'Shadow Shinobi',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M12.8 14.2C14.2 11.7 16.9 10.4 20 10.4" stroke="url(#vgRimTop)" stroke-width="1.7" stroke-linecap="round"/>
          <path d="M10.1 15.2H29.9V18.8H10.1Z" fill="url(#vgCrimson3D)"/>
          <path d="M29.6 17.0L34.4 14.6L33.2 17.4L34.8 19.6L29.6 18.2Z" fill="url(#vgCrimson3D)"/>
          <circle cx="29.6" cy="17.1" r="1.4" fill="#991B1B"/>
        </g>
        <path d="M14.2 19.8L18.4 21.1" stroke="#09090B" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M25.8 19.8L21.6 21.1" stroke="#09090B" stroke-width="1.8" stroke-linecap="round"/>
        <ellipse cx="16.4" cy="21.9" rx="1.8" ry="1.95" fill="url(#vgEye3D)"/>
        <ellipse cx="23.6" cy="21.9" rx="1.8" ry="1.95" fill="url(#vgEye3D)"/>
        <circle cx="17.0" cy="21.2" r="0.68" fill="#FFFFFF"/>
        <circle cx="24.2" cy="21.2" r="0.68" fill="#FFFFFF"/>
      `
    },
    {
      id: 'halo',
      label: 'Aether Angel',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <ellipse cx="20" cy="6.1" rx="6.4" ry="1.85" fill="none" stroke="url(#vgGold3D)" stroke-width="2.0"/>
          <ellipse cx="20" cy="5.7" rx="6.0" ry="1.5" fill="none" stroke="#FEF9C3" stroke-width="0.65" stroke-opacity="0.85"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgBodyWarm3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M12.6 15.6C13.8 12.6 16.6 10.7 20 10.6" stroke="url(#vgRimTop)" stroke-width="1.9" stroke-linecap="round"/>
        </g>
        <ellipse cx="13.4" cy="21.8" rx="2.1" ry="1.3" fill="url(#vgBlush)"/>
        <ellipse cx="26.6" cy="21.8" rx="2.1" ry="1.3" fill="url(#vgBlush)"/>
        <path d="M14.3 19.4C15.1 17.6 17.7 17.6 18.5 19.4" stroke="#18181B" stroke-width="2.0" stroke-linecap="round" fill="none"/>
        <path d="M21.5 19.4C22.3 17.6 24.9 17.6 25.7 19.4" stroke="#18181B" stroke-width="2.0" stroke-linecap="round" fill="none"/>
        <path d="M17.8 23.3C18.9 24.7 21.1 24.7 22.2 23.3" stroke="#18181B" stroke-width="1.65" stroke-linecap="round" fill="none"/>
      `
    },
    {
      id: 'horns',
      label: 'Nether Imp',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="M13.6 12.6C11.4 10.6 10.9 7.8 12.6 6.2C13.5 8.1 14.8 9.4 16.5 10.2Z" fill="url(#vgCrimson3D)"/>
          <path d="M26.4 12.6C28.6 10.6 29.1 7.8 27.4 6.2C26.5 8.1 25.2 9.4 23.5 10.2Z" fill="url(#vgCrimson3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M13.0 15.6C14.2 12.8 16.8 11.0 20 10.8" stroke="url(#vgRimTop)" stroke-width="1.7" stroke-linecap="round"/>
        </g>
        <ellipse cx="16.5" cy="19.3" rx="2.0" ry="2.2" fill="url(#vgEye3D)"/>
        <ellipse cx="23.5" cy="19.3" rx="2.0" ry="2.2" fill="url(#vgEye3D)"/>
        <circle cx="17.2" cy="18.4" r="0.72" fill="#FFFFFF"/>
        <circle cx="24.2" cy="18.4" r="0.72" fill="#FFFFFF"/>
        <path d="M17.2 23.4C18.8 24.9 21.2 24.9 22.8 23.4" stroke="#18181B" stroke-width="1.65" stroke-linecap="round" fill="none"/>
        <polygon points="18.3,23.9 19.0,25.5 19.7,24.2" fill="#FFFFFF"/>
        <polygon points="21.7,23.9 21.0,25.5 20.3,24.2" fill="#FFFFFF"/>
      `
    },
    {
      id: 'wizard',
      label: 'Arcane Mage',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <ellipse cx="20" cy="12.5" rx="9.6" ry="2.3" fill="#4C1D95"/>
          <path d="M13.2 12.4L19.4 3.4C19.8 2.9 20.6 3.0 20.8 3.6L26.8 12.4Z" fill="#6D28D9"/>
          <path d="M15.6 10.4L19.5 4.6" stroke="#C4B5FD" stroke-width="1.2" stroke-linecap="round" stroke-opacity="0.75"/>
          <path d="M14.2 11.4C17.8 12.3 22.2 12.3 25.8 11.4" stroke="url(#vgGold3D)" stroke-width="1.6" stroke-linecap="round" fill="none"/>
          <polygon points="20,7.2 20.5,8.4 21.8,8.5 20.8,9.3 21.1,10.5 20,9.8 18.9,10.5 19.2,9.3 18.2,8.5 19.5,8.4" fill="#FDE047"/>
        </g>
        <ellipse cx="16.5" cy="19.6" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <ellipse cx="23.5" cy="19.6" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <circle cx="17.2" cy="18.8" r="0.75" fill="#FFFFFF"/>
        <circle cx="24.2" cy="18.8" r="0.75" fill="#FFFFFF"/>
        <circle cx="20" cy="23.6" r="1.35" fill="url(#vgEye3D)"/>
      `
    },
    {
      id: 'headphones',
      label: 'Lo-Fi Beats',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="M10.4 18.2C10.4 12.4 14.6 8.2 20 8.2C25.4 8.2 29.6 12.4 29.6 18.2" stroke="#1E293B" stroke-width="2.4" stroke-linecap="round" fill="none"/>
          <path d="M12.2 13.8C14.0 10.6 16.8 9.0 20 9.0" stroke="#64748B" stroke-width="1.0" stroke-linecap="round" fill="none"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M13.2 15.6C14.4 12.8 17.0 11.0 20 10.9" stroke="url(#vgRimTop)" stroke-width="1.7" stroke-linecap="round"/>
          <rect x="7.4" y="15.6" width="3.8" height="6.8" rx="1.9" fill="#0F172A"/>
          <rect x="8.3" y="16.8" width="1.9" height="4.4" rx="0.95" fill="url(#vgVioletGlow)"/>
          <rect x="28.8" y="15.6" width="3.8" height="6.8" rx="1.9" fill="#0F172A"/>
          <rect x="29.8" y="16.8" width="1.9" height="4.4" rx="0.95" fill="url(#vgVioletGlow)"/>
        </g>
        <ellipse cx="16.6" cy="19.2" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <ellipse cx="23.4" cy="19.2" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <circle cx="17.3" cy="18.3" r="0.75" fill="#FFFFFF"/>
        <circle cx="24.1" cy="18.3" r="0.75" fill="#FFFFFF"/>
        <path d="M18.0 23.5C19.1 24.6 20.9 24.6 22.0 23.5" stroke="#18181B" stroke-width="1.6" stroke-linecap="round" fill="none"/>
      `
    },
    {
      id: 'pirate',
      label: 'Dread Corsair',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBodyWarm3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M10.2 14.8C13.4 13.4 26.6 13.4 29.8 14.8L28.6 17.6C25.6 16.5 14.4 16.5 11.4 17.6Z" fill="url(#vgCrimson3D)"/>
          <path d="M12.2 14.6C16.2 13.7 23.8 13.7 27.8 14.6" stroke="#FCA5A5" stroke-width="0.9" stroke-linecap="round" fill="none"/>
          <path d="M11.6 16.6L28.4 21.4" stroke="#18181B" stroke-width="1.35" stroke-linecap="round"/>
          <circle cx="16.5" cy="18.9" r="2.75" fill="#09090B" stroke="#3F3F46" stroke-width="0.7"/>
          <ellipse cx="15.8" cy="18.1" rx="0.9" ry="0.5" transform="rotate(-25 15.8 18.1)" fill="#FFFFFF" fill-opacity="0.35"/>
        </g>
        <ellipse cx="23.5" cy="19.6" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <circle cx="24.2" cy="18.7" r="0.75" fill="#FFFFFF"/>
        <path d="M18.2 24.2C19.6 25.2 21.5 24.8 22.5 23.7" stroke="#18181B" stroke-width="1.65" stroke-linecap="round" fill="none"/>
      `
    },
    {
      id: 'monocle',
      label: 'Dapper Baron',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBodyWarm3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <ellipse cx="20" cy="11.2" rx="8.4" ry="1.9" fill="#18181B"/>
          <rect x="14.6" y="4.2" width="10.8" height="7.0" rx="1.6" fill="#27272A"/>
          <rect x="15.5" y="4.8" width="2.2" height="5.8" rx="0.9" fill="#52525B" fill-opacity="0.55"/>
          <rect x="14.6" y="9.1" width="10.8" height="1.7" fill="url(#vgVioletGlow)"/>
        </g>
        <ellipse cx="16.5" cy="19.3" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <ellipse cx="23.5" cy="19.3" rx="1.95" ry="2.2" fill="url(#vgEye3D)"/>
        <circle cx="17.2" cy="18.4" r="0.75" fill="#FFFFFF"/>
        <circle cx="24.2" cy="18.4" r="0.75" fill="#FFFFFF"/>
        <circle cx="23.5" cy="19.3" r="3.45" fill="#BAE6FD" fill-opacity="0.18" stroke="url(#vgGold3D)" stroke-width="1.25"/>
        <path d="M26.9 20.6C27.8 23.0 27.2 26.2 25.6 28.2" stroke="url(#vgGold3D)" stroke-width="0.95" stroke-linecap="round" fill="none"/>
        <path d="M18.2 24.0C19.3 24.8 20.9 24.8 22.0 24.0" stroke="#18181B" stroke-width="1.55" stroke-linecap="round" fill="none"/>
      `
    },
    {
      id: 'glitch',
      label: 'Prism Glitch',
      svg: `
        <ellipse cx="20" cy="36.6" rx="8.4" ry="2.1" fill="url(#vgShadow)"/>
        <path d="${VG_BODY_PATH}" transform="translate(-1.8 0)" fill="#22D3EE" fill-opacity="0.65"/>
        <path d="${VG_BODY_PATH}" transform="translate(1.8 0)" fill="#F43F5E" fill-opacity="0.65"/>
        <g filter="url(#vgDrop3D)">
          <path d="${VG_BODY_PATH}" fill="url(#vgBody3D)"/>
          <path d="${VG_BODY_PATH}" fill="url(#vgTailAO)"/>
          <path d="M12.6 15.6C13.8 12.6 16.6 10.7 20 10.6" stroke="url(#vgRimTop)" stroke-width="1.9" stroke-linecap="round"/>
        </g>
        <rect x="14.3" y="17.8" width="4.4" height="2.4" rx="1.2" fill="url(#vgEye3D)"/>
        <rect x="21.3" y="17.8" width="4.4" height="2.4" rx="1.2" fill="url(#vgEye3D)"/>
        <circle cx="15.6" cy="18.7" r="0.65" fill="#22D3EE"/>
        <circle cx="22.6" cy="18.7" r="0.65" fill="#F43F5E"/>
        <path d="M16.8 23.6L18.4 22.4L20 23.8L21.6 22.4L23.2 23.6" stroke="#18181B" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
      `
    }
  ];

 let avatarDraft = null;
 let ghostPreviewId = 'phantom';

 function loadAvatars() {
 try {
 const parsed = JSON.parse(localStorage.getItem(AVATAR_KEY) || '{}');
 return parsed && typeof parsed === 'object' ? parsed : {};
 } catch (e) {
 return {};
 }
 }

 function currentAvatar(addr = walletState.fullAddress) {
 return loadAvatars()[addr] || { kind: 'photo', src: DEFAULT_AVATAR_SRC };
 }

 function colorForId(id) {
 return AVATAR_COLORS.find(c => c.id === id) || AVATAR_COLORS[0];
 }

 function ghostForId(id) {
 return VANTA_GHOSTS.find(g => g.id === id) || VANTA_GHOSTS[0];
 }

 function renderGhostSvg(ghostId, size = 44) {
 const ghost = ghostForId(ghostId);
 return `
 <svg width="${size}" height="${size}" viewBox="0 0 40 40" fill="none" aria-hidden="true" class="block">
 ${VANTA_GHOST_DEFS}
 ${ghost.svg}
 </svg>
 `;
 }

 function buildAvatarInnerHtml(av, size = 44) {
 if (!av || av.kind === 'photo') {
 const src = (av && av.src) ? av.src : DEFAULT_AVATAR_SRC;
 return `<img src="${escapeText(src)}" alt="Profile" class="w-full h-full object-cover object-top" />`;
 }
 const c = colorForId(av.colorId);
 const bg = `radial-gradient(circle at 28% 22%, rgba(255,255,255,0.28) 0%, transparent 56%), linear-gradient(145deg, ${c.from} 0%, ${c.to} 100%)`;
 if (av.kind === 'ghost') {
 return `<span class="w-full h-full flex items-center justify-center" style="background:${bg};">${renderGhostSvg(av.ghostId, size)}</span>`;
 }
 const label = (getClaimedHandle() || shortAddrFor(walletState.fullAddress)).replace(/^0x/i, '');
 const initials = label.slice(0, 2).toUpperCase() || 'VA';
 return `<span class="w-full h-full flex items-center justify-center text-white font-semibold tracking-tight select-none" style="background:${bg}; font-size:${Math.round(size * 0.36)}px;">${escapeText(initials)}</span>`;
 }

 function renderAvatars() {
 const av = currentAvatar();
 const headerEl = document.getElementById('headerAvatar');
 if (headerEl) headerEl.innerHTML = buildAvatarInnerHtml(av, 44);
 const settingsEl = document.getElementById('settingsAvatar');
 if (settingsEl) settingsEl.innerHTML = buildAvatarInnerHtml(av, 48);
 const profileEl = document.getElementById('profileSheetAvatar');
 if (profileEl) profileEl.innerHTML = buildAvatarInnerHtml(av, 48);
 }

 function openAvatarEditor() {
 avatarDraft = { ...currentAvatar() };
 if (avatarDraft.kind === 'ghost' && avatarDraft.ghostId) {
 ghostPreviewId = avatarDraft.ghostId;
 }
 const backdrop = document.getElementById('sheetBackdrop');
 const body = document.getElementById('sheetBody');
 body.scrollTop = 0;
 paintAvatarEditorSheet();
 backdrop.classList.add('open');
 }

 function paintAvatarEditorSheet() {
 const body = document.getElementById('sheetBody');
 if (!body) return;
 const av = avatarDraft || currentAvatar();
 const activeColorId = av.colorId || 'violet';

 body.innerHTML = `
 <div>
 <div class="flex items-center justify-between mb-3">
 <span class="w-[32px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Profile picture</h3>
 <button onclick="closeSheet()" aria-label="Close" class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <div class="flex flex-col items-center py-2">
 <div id="avatarEditorPreview" class="w-[88px] h-[88px] rounded-full overflow-hidden ring-2 ring-[var(--hairline)] shadow-md">
 ${buildAvatarInnerHtml(av, 88)}
 </div>
 <span class="mt-2 text-[11.5px] font-medium text-[var(--ink-2)]">
 ${av.kind === 'photo' ? 'Uploaded photo' : av.kind === 'ghost' ? `Vanta Ghost · ${escapeText(ghostForId(av.ghostId).label)}` : `${escapeText(colorForId(activeColorId).label)} badge`}
 </span>
 </div>

 <div class="mt-3">
 <input id="avatarFileInput" type="file" accept="image/*" onchange="handleAvatarFileSelected(this)" class="hidden" />
 <button type="button" onclick="document.getElementById('avatarFileInput').click()" class="w-full h-[46px] rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] border border-[var(--hairline)] text-[13.5px] font-semibold text-[var(--ink-1)] flex items-center justify-center gap-2 tap-scale">
 <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
 <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
 <polyline points="17 8 12 3 7 8"></polyline>
 <line x1="12" y1="3" x2="12" y2="15"></line>
 </svg>
 Upload photo
 </button>
 </div>

 <div class="mt-4">
 <div class="flex items-center justify-between mb-2">
 <span class="text-[11.5px] font-semibold text-[var(--ink-2)]">Vanta Ghost</span>
 <span class="text-[11px] font-medium text-[var(--accent-text)]">${VANTA_GHOSTS.length} styles</span>
 </div>
 <div class="grid grid-cols-4 gap-2">
 ${VANTA_GHOSTS.map(g => {
 const selected = av.kind === 'ghost' && av.ghostId === g.id;
 const c = colorForId(activeColorId);
 const bg = `radial-gradient(circle at 28% 22%, rgba(255,255,255,0.28) 0%, transparent 56%), linear-gradient(145deg, ${c.from} 0%, ${c.to} 100%)`;
 return `
 <button type="button" onclick="selectAvatarGhost('${g.id}')" title="${escapeText(g.label)}" aria-label="${escapeText(g.label)}"
 class="h-[60px] rounded-[18px] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] flex items-center justify-center tap-scale transition-all ${selected ? 'ring-2 ring-[var(--accent-text)] bg-[var(--accent-wash)]' : 'border border-[var(--hairline)]'}">
 <span class="w-[46px] h-[46px] rounded-full flex items-center justify-center overflow-hidden shadow-sm" style="background:${bg};">
 ${renderGhostSvg(g.id, 46)}
 </span>
 </button>
 `;
 }).join('')}
 </div>
 </div>

 <div class="mt-4">
 <div class="flex items-center justify-between mb-2">
 <span class="text-[11.5px] font-semibold text-[var(--ink-2)]">Backdrop color</span>
 ${av.kind === 'photo' ? `<span class="text-[11px] text-[var(--ink-2)]">applies to ghost &amp; initials</span>` : ''}
 </div>
 <div class="grid grid-cols-6 gap-2">
 ${AVATAR_COLORS.map(c => {
 const selected = (av.kind === 'ghost' || av.kind === 'color') && activeColorId === c.id;
 return `
 <button type="button" onclick="selectAvatarColor('${c.id}')" aria-label="${escapeText(c.label)}"                class="aspect-square w-full rounded-full flex items-center justify-center tap-scale transition-all ${selected ? 'ring-2 ring-inset ring-[var(--ink-1)]' : 'opacity-90 hover:opacity-100'}"
 style="background: linear-gradient(145deg, ${c.from} 0%, ${c.to} 100%);">
 ${selected ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>` : ''}
 </button>
 `;
 }).join('')}
 </div>
 </div>

 <button type="button" onclick="saveAvatarSelection()" class="mt-5 w-full h-[50px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[14.5px] font-semibold tap-scale">
 Save
 </button>
 </div>
 `;
 }

 function selectAvatarGhost(ghostId) {
 ghostPreviewId = ghostId;
 const colorId = (avatarDraft && avatarDraft.colorId) || 'violet';
 avatarDraft = { kind: 'ghost', ghostId, colorId };
 paintAvatarEditorSheet();
 }

 function selectAvatarColor(colorId) {
 if (avatarDraft && avatarDraft.kind === 'ghost') {
 avatarDraft = { kind: 'ghost', ghostId: avatarDraft.ghostId || ghostPreviewId, colorId };
 } else {
 avatarDraft = { kind: 'color', colorId };
 }
 paintAvatarEditorSheet();
 }

 function handleAvatarFileSelected(inputEl) {
 const file = inputEl && inputEl.files && inputEl.files[0];
 if (!file) return;
 if (!file.type || !file.type.startsWith('image/')) {
 showToast('Choose an image file');
 return;
 }
 const reader = new FileReader();
 reader.onload = () => {
 const img = new Image();
 img.onload = () => {
 const size = 256;
 const canvas = document.createElement('canvas');
 canvas.width = size;
 canvas.height = size;
 const ctx = canvas.getContext('2d');
 const side = Math.min(img.width, img.height);
 const sx = (img.width - side) / 2;
 const sy = (img.height - side) / 2;
 ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
 const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
 const colorId = (avatarDraft && avatarDraft.colorId) || 'violet';
 avatarDraft = { kind: 'photo', src: dataUrl, colorId };
 paintAvatarEditorSheet();
 };
 img.onerror = () => showToast('Could not read image');
 img.src = reader.result;
 };
 reader.readAsDataURL(file);
 }

 function saveAvatarSelection() {
 if (!avatarDraft) return;
 const store = loadAvatars();
 store[walletState.fullAddress] = avatarDraft;
 try { localStorage.setItem(AVATAR_KEY, JSON.stringify(store)); } catch (e) {}
 renderAvatars();
 closeSheet();
 showToast('Profile picture updated');
 }

 /**
 * A build from before onboarding claimed names has `vanta-onboarded` set and no
 * handle anywhere. Ask the registry what this identity owns; if it owns nothing,
 * open the claim sheet once so the name can be registered.
 */
 async function recoverClaimedHandle() {
 const owner = privateOwnerAddress();
 if (!owner || getClaimedHandle()) return;
 let owned = [];
 try {
 const names = await namesReady();
 owned = await names.ownedNames(owner);
 } catch (err) {
 // A registry that cannot answer is not a wallet without a name.
 return;
 }
 const record = owned[0];
 const handle = record?.handle || (record?.name ? `${record.name}.vanta` : '');
 if (handle) {
 cacheClaimedHandle(owner, handle);
 renderWalletIdentity();
 return;
 }
 if (localStorage.getItem('vanta-onboarded') && !localStorage.getItem('vanta-claim-prompted')) {
 localStorage.setItem('vanta-claim-prompted', '1');
 openClaimSheet();
 }
 }

 function renderWalletIdentity() {
 const label = identityLabel();
 const claimed = getClaimedHandle();
 walletState.walletName = label;

 const headerEl = document.getElementById('walletAddressLabel');
 if (headerEl) headerEl.textContent = label;

 const settingsNameEl = document.getElementById('settingsWalletName');
 if (settingsNameEl) settingsNameEl.textContent = label;

 const settingsAddrEl = document.getElementById('settingsWalletAddr');
 if (settingsAddrEl) settingsAddrEl.textContent = shortAddrFor(walletState.fullAddress);

 const badgeEl = document.getElementById('settingsClaimedBadge');
 if (badgeEl) badgeEl.classList.toggle('hidden', !claimed);

 const claimBtnEl = document.getElementById('settingsClaimBtn');
 if (claimBtnEl) claimBtnEl.classList.toggle('hidden', Boolean(claimed));
 }

 function normalizeVantaInput(raw) {
 // Same alphabet the registry accepts (relayer/db.js describeNameProblem):
 // lowercase letters, digits and single hyphens. Type anything else and it
 // simply never appears, instead of surviving until the claim is rejected.
 return String(raw || '')
 .toLowerCase()
 .replace(/\.vanta$/i, '')
 .replace(/[^a-z0-9-]/g, '')
 .replace(/-{2,}/g, '-')
 .slice(0, 20);
 }

 function isVantaNameTaken(cleanName) {
 if (RESERVED_HANDLES.has(cleanName)) return true;
 const full = `${cleanName}.vanta`;
 const store = loadVantaNames();
 const owner = privateOwnerAddress();
 return Object.entries(store).some(([addr, handle]) => addr !== owner && handle === full);
 }

 function openClaimSheet() {
 if (claimCheckTimer) {
 clearTimeout(claimCheckTimer);
 claimCheckTimer = null;
 }
 const existing = getClaimedHandle();
 const seed = existing ? existing.replace(/\.vanta$/i, '') : '';
 claimStepState = {
 raw: seed,
 status: seed ? 'available' : 'idle',
 message: seed ? `${seed}.vanta is active on this wallet` : '2–20 letters, numbers, or hyphens',
 claiming: false
 };

 const backdrop = document.getElementById('sheetBackdrop');
 const body = document.getElementById('sheetBody');
 body.scrollTop = 0;
 paintClaimVantaSheet();
 backdrop.classList.add('open');

 setTimeout(() => {
 const inp = document.getElementById('vantaClaimInput');
 if (inp) {
 inp.focus();
 inp.setSelectionRange(inp.value.length, inp.value.length);
 }
 }, 90);
 }

 function paintClaimVantaSheet() {
 const body = document.getElementById('sheetBody');
 if (!body) return;
 const { raw, status, message, claiming } = claimStepState;
 const canSubmit = status === 'available' && !claiming;

 const borderClass = status === 'available'
 ? 'border-emerald-500/70'
 : status === 'taken' || status === 'invalid'
 ? 'border-rose-500/70'
 : status === 'checking'
 ? 'border-[#8B7CF6]'
 : 'border-[var(--hairline)]';

 const statusHtml = status === 'checking'
 ? `<span class="w-3.5 h-3.5 rounded-full border-2 border-[var(--accent-text)] border-t-transparent claim-spinner inline-block"></span><span class="text-[var(--accent-text)]">${escapeText(message)}</span>`
 : status === 'available'
 ? `<span class="w-4 h-4 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span><span class="text-emerald-500 font-semibold">${escapeText(message)}</span>`
 : status === 'taken' || status === 'invalid'
 ? `<span class="w-4 h-4 rounded-full bg-rose-500/15 text-rose-500 flex items-center justify-center shrink-0"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></span><span class="text-rose-500 font-medium">${escapeText(message)}</span>`
 : `<span class="text-[var(--ink-2)]">${escapeText(message)}</span>`;

 const suggestionsHtml = SUGGESTED_HANDLES.map(s => `
 <button type="button" onclick="pickSuggestedVantaName('${s}')" class="px-2.5 py-1 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] border border-[var(--hairline)] text-[11.5px] font-medium text-[var(--ink-1)] tap-scale">
 ${s}.vanta
 </button>
 `).join('');

 body.innerHTML = `
 <div id="vantaClaimContainer" class="relative">
 <div class="flex items-center justify-between">
 <span class="w-[32px]"></span>
 <h3 class="text-[18px] font-semibold text-[var(--ink-1)] tracking-[-0.02em]">Claim .vanta name</h3>
 <button onclick="closeSheet()" aria-label="Close" class="w-[32px] h-[32px] rounded-full bg-[var(--surface-3)] hover:bg-[var(--surface-hover)] text-[var(--ink-1)] flex items-center justify-center tap-scale">
 <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
 <line x1="18" y1="6" x2="6" y2="18"></line>
 <line x1="6" y1="6" x2="18" y2="18"></line>
 </svg>
 </button>
 </div>

 <p class="mt-2 text-center text-[12.5px] text-[var(--ink-2)] leading-relaxed px-2">
 Claim your <span class="text-[var(--ink-1)] font-semibold">.vanta</span> name so people can send to you instead of a 44-character key.
 </p>

 <div class="mt-4">
 <div id="vantaInputShell" class="h-[54px] px-4 rounded-[20px] bg-[var(--surface-2)] border ${borderClass} flex items-center justify-between gap-1 transition-colors">
 <input
 id="vantaClaimInput"
 type="text"
 maxlength="20"
 value="${escapeText(raw)}"
 placeholder="yourname"
 spellcheck="false"
 autocomplete="off"
 autocapitalize="off"
 oninput="onVantaNameInput(this.value)"
 onkeydown="if(event.key==='Enter'){ event.preventDefault(); confirmClaimVantaName(); }"
 class="w-full bg-transparent text-[17px] font-semibold text-[var(--ink-1)] tracking-[-0.01em] outline-none"
 />
 <span class="text-[16px] font-semibold text-[var(--accent-text)] shrink-0 select-none">.vanta</span>
 </div>

 <div id="vantaStatusLine" class="mt-2 min-h-[20px] px-1 flex items-center gap-2 text-[12px]">
 ${statusHtml}
 </div>

 <div class="mt-3 flex items-center gap-1.5 flex-wrap">
 <span class="text-[11px] font-medium text-[var(--ink-2)] mr-0.5">Try:</span>
 ${suggestionsHtml}
 </div>
 </div>

 <button
 id="vantaClaimSubmitBtn"
 type="button"
 ${canSubmit ? '' : 'disabled'}
 onclick="confirmClaimVantaName()"
 class="mt-5 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-semibold tracking-[-0.01em] flex items-center justify-center gap-2 transition-all tap-scale ${canSubmit ? 'opacity-100 cursor-pointer shadow-[0_10px_24px_rgba(11,11,12,0.16)]' : 'opacity-40 cursor-not-allowed'}"
 >
 ${claiming
 ? `<span class="w-4 h-4 rounded-full border-2 border-current border-t-transparent claim-spinner"></span><span>Claiming…</span>`
 : `<span>${raw ? `Claim ${escapeText(raw)}.vanta` : 'Claim name'}</span>`}
 </button>
 </div>
 `;
 }

 function updateVantaClaimLiveDom() {
 const shell = document.getElementById('vantaInputShell');
 const statusLine = document.getElementById('vantaStatusLine');
 const btn = document.getElementById('vantaClaimSubmitBtn');
 if (!shell || !statusLine || !btn) return;

 const { raw, status, message, claiming } = claimStepState;
 const canSubmit = status === 'available' && !claiming;

 shell.className = `h-[54px] px-4 rounded-[20px] bg-[var(--surface-2)] border ${
 status === 'available' ? 'border-emerald-500/70'
 : status === 'taken' || status === 'invalid' ? 'border-rose-500/70'
 : status === 'checking' ? 'border-[#8B7CF6]'
 : 'border-[var(--hairline)]'
 } flex items-center justify-between gap-1 transition-colors`;

 statusLine.innerHTML = status === 'checking'
 ? `<span class="w-3.5 h-3.5 rounded-full border-2 border-[var(--accent-text)] border-t-transparent claim-spinner inline-block"></span><span class="text-[var(--accent-text)]">${escapeText(message)}</span>`
 : status === 'available'
 ? `<span class="w-4 h-4 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span><span class="text-emerald-500 font-semibold">${escapeText(message)}</span>`
 : status === 'taken' || status === 'invalid'
 ? `<span class="w-4 h-4 rounded-full bg-rose-500/15 text-rose-500 flex items-center justify-center shrink-0"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></span><span class="text-rose-500 font-medium">${escapeText(message)}</span>`
 : `<span class="text-[var(--ink-2)]">${escapeText(message)}</span>`;

 btn.disabled = !canSubmit;
 btn.className = `mt-5 w-full h-[52px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[15px] font-semibold tracking-[-0.01em] flex items-center justify-center gap-2 transition-all tap-scale ${
 canSubmit ? 'opacity-100 cursor-pointer shadow-[0_10px_24px_rgba(11,11,12,0.16)]' : 'opacity-40 cursor-not-allowed'
 }`;
 btn.innerHTML = claiming
 ? `<span class="w-4 h-4 rounded-full border-2 border-current border-t-transparent claim-spinner"></span><span>Claiming…</span>`
 : `<span>${raw ? `Claim ${escapeText(raw)}.vanta` : 'Claim name'}</span>`;
 }

 function pickSuggestedVantaName(name) {
 if (claimStepState.claiming) return;
 const inp = document.getElementById('vantaClaimInput');
 if (inp) inp.value = name;
 onVantaNameInput(name);
 }

 function onVantaNameInput(rawVal) {
 if (claimStepState.claiming) return;
 const clean = normalizeVantaInput(rawVal);
 const inp = document.getElementById('vantaClaimInput');
 if (inp && inp.value !== clean) inp.value = clean;

 claimStepState.raw = clean;
 if (claimCheckTimer) {
 clearTimeout(claimCheckTimer);
 claimCheckTimer = null;
 }

 if (!clean) {
 claimStepState.status = 'idle';
 claimStepState.message = '2–20 letters, numbers, or hyphens';
 updateVantaClaimLiveDom();
 return;
 }

 if (clean.length < 2 || !/^[a-z0-9]/.test(clean) || !/[a-z0-9]$/.test(clean)) {
 claimStepState.status = 'invalid';
 claimStepState.message = clean.length < 2
 ? 'One more character needed'
 : 'Cannot start or end with a hyphen';
 updateVantaClaimLiveDom();
 return;
 }

 claimStepState.status = 'checking';
 claimStepState.message = `Checking ${clean}.vanta…`;
 updateVantaClaimLiveDom();

 claimCheckTimer = setTimeout(async () => {
 if (claimStepState.raw !== clean) return;
 if (isVantaNameTaken(clean)) {
 claimStepState.status = 'taken';
 claimStepState.message = `${clean}.vanta is already claimed`;
 updateVantaClaimLiveDom();
 return;
 }
 const result = await checkVantaNameAvailability(clean);
 // The user may have typed something else while the registry answered.
 if (claimStepState.raw !== clean) return;
 if (result.available) {
 claimStepState.status = 'available';
 claimStepState.message = `${clean}.vanta is available`;
 } else if (result.error) {
 claimStepState.status = 'error';
 claimStepState.message = result.error;
 } else {
 claimStepState.status = 'taken';
 claimStepState.message = result.reason === 'reserved'
 ? 'That name is reserved'
 : `${clean}.vanta is already claimed`;
 }
 updateVantaClaimLiveDom();
 }, 220);
 }

 function spawnClaimSparks(container) {
 if (!container) return;
 const colors = ['#8B7CF6', '#10B981', '#A78BFA', '#34D399', '#FBBF24'];
 for (let i = 0; i < 16; i++) {
 const dot = document.createElement('span');
 dot.className = 'claim-spark';
 const angle = (Math.PI * 2 * i) / 16 + (Math.random() - 0.5) * 0.25;
 const dist = 48 + Math.random() * 54;
 dot.style.left = '50%';
 dot.style.top = '34%';
 dot.style.background = colors[i % colors.length];
 dot.style.setProperty('--tx', `${Math.cos(angle) * dist}px`);
 dot.style.setProperty('--ty', `${Math.sin(angle) * dist - 8}px`);
 dot.style.setProperty('--rot', `${Math.round(Math.random() * 360)}deg`);
 container.appendChild(dot);
 setTimeout(() => dot.remove(), 900);
 }
 }

 async function confirmClaimVantaName() {
 if (claimStepState.status !== 'available' || claimStepState.claiming) return;
 const name = claimStepState.raw;
 const fullHandle = `${name}.vanta`;
 const owner = privateOwnerAddress();
 if (!owner) {
 showToast('Your private identity is not ready yet');
 return;
 }

 claimStepState.claiming = true;
 updateVantaClaimLiveDom();

 try {
 // The claim is signed with X's seed and verified by the relayer, so the
 // registry row points at the identity that owns the notes — not at the
 // public funding wallet.
 const names = await namesReady();
 const result = await names.claimName({ name, ownerAddress: owner });
 if (!result.ok) throw new Error(result.error || 'The registry rejected that claim');
 const claimedHandle = result.handle || fullHandle;
 cacheClaimedHandle(owner, claimedHandle);

 renderWalletIdentity();
 const body = document.getElementById('sheetBody');
 if (!body) {
 claimStepState.claiming = false;
 return;
 }

 body.innerHTML = `
 <div id="vantaClaimSuccessCard" class="relative py-3 flex flex-col items-center text-center">
 <div class="w-[68px] h-[68px] rounded-full bg-[var(--accent-wash)] flex items-center justify-center pop-spring">
 <div class="w-[46px] h-[46px] rounded-full bg-gradient-to-br from-[#8B7CF6] to-[#10B981] text-white flex items-center justify-center shadow-md">
 <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
 <polyline points="20 6 9 17 4 12"></polyline>
 </svg>
 </div>
 </div>

 <div class="mt-3 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full vanta-claimed-pill text-[10.5px] font-bold tracking-[0.06em] text-[var(--accent-text)]">
 CLAIMED
 </div>

 <div class="mt-2 text-[22px] font-semibold text-[var(--ink-1)] handle-lock-in">
 ${escapeText(claimedHandle)}
 </div>
 <div class="mt-1 text-[12.5px] text-[var(--ink-2)]">
 Linked to ${shortAddrFor(owner)}
 </div>

 <div class="mt-5 w-full grid grid-cols-2 gap-2.5">
 <button type="button" onclick="copyTextValue(this.dataset.copy, 'Handle copied')" data-copy="${escapeText(claimedHandle)}" class="h-[46px] rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] border border-[var(--hairline)] text-[13.5px] font-semibold text-[var(--ink-1)] tap-scale">
 Copy handle
 </button>
 <button type="button" onclick="closeSheet()" class="h-[46px] rounded-full bg-[var(--solid)] text-[var(--on-solid)] text-[13.5px] font-semibold tap-scale">
 Done
 </button>
 </div>
 </div>
 `;

 spawnClaimSparks(document.getElementById('vantaClaimSuccessCard'));
 showToast(`Claimed ${claimedHandle}`);
 claimStepState.claiming = false;
 } catch (err) {
 claimStepState.claiming = false;
 claimStepState.status = 'error';
 claimStepState.message = err?.message || 'Claim failed';
 updateVantaClaimLiveDom();
 showToast(claimStepState.message);
 }
 }

 // =========================================================================
 // INCOMING SHIELDED DEPOSIT SWEEP ENGINE (AUTO-DISSOLVES ONCE SWEPT)
 // =========================================================================
 let isSweepingIncoming = false;

 function renderIncomingSweepLayer() {
   const shell = document.getElementById('vaultSlotShell');
   const layer = document.getElementById('incomingSweepLayer');
   const metaEl = document.getElementById('incomingSweepMeta');
   const usdEl = document.getElementById('incomingSweepUsd');
   if (!shell || !layer) return;

   const inc = walletState.pendingIncoming;
   if (!inc || !inc.active) {
     shell.classList.remove('has-incoming');
     if (metaEl) metaEl.textContent = '';
     if (usdEl) usdEl.textContent = '';
     layer.classList.add('is-hidden');
     layer.setAttribute('aria-hidden', 'true');
     return;
   }

   if (metaEl) metaEl.textContent = `Incoming · ${inc.amount} ${inc.token}`;
   if (usdEl) usdEl.textContent = `+$${inc.usdValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
   layer.classList.remove('is-hidden', 'is-sweeping-up');
   layer.removeAttribute('aria-hidden');
   shell.classList.add('has-incoming');
 }

 function spawnBalanceDeltaChip(usdGain) {
   const anchor = document.getElementById('balanceDeltaAnchor');
   if (!anchor) return;
   const chip = document.createElement('div');
   chip.className = 'balance-delta-chip px-3 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-500 text-[12px] font-semibold whitespace-nowrap';
   chip.textContent = `+$${usdGain.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
   anchor.appendChild(chip);
   setTimeout(() => chip.remove(), 1500);
 }

 let engineSyncWatched = false;

 async function executeIncomingSweep() {
 if (isSweepingIncoming || !walletState.pendingIncoming || !walletState.pendingIncoming.active) return;
 isSweepingIncoming = true;

 const btn = document.getElementById('incomingSweepBtn');
 const layer = document.getElementById('incomingSweepLayer');
 const shell = document.getElementById('vaultSlotShell');
 const inc = walletState.pendingIncoming;
 const idleLabel = `
   <span>Sweep</span>
   <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
   <line x1="12" y1="19" x2="12" y2="5"></line>
   <polyline points="5 12 12 5 19 12"></polyline>
   </svg>
 `;
 const resetButton = () => {
   isSweepingIncoming = false;
   if (btn) {
     btn.disabled = false;
     btn.innerHTML = idleLabel;
   }
 };

 if (btn) {
   btn.disabled = true;
   btn.innerHTML = `
     <span class="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent sweep-btn-spinner inline-block"></span>
     <span>Sweeping</span>
   `;
 }

 // A sweep moves money, so the device gets a chance to confirm it is the owner.
 // In a browser there is no bridge and the gate allows the move.
 const biometrics = window.vantaBiometrics;
 if (biometrics && typeof biometrics.confirm === 'function') {
   const allowed = await biometrics.confirm({
     title: `Sweep ${inc.amount} ${inc.token}`,
     subtitle: 'Confirm to move it to your private balance.',
     notify: showToast,
   });
   if (!allowed) {
     resetButton();
     return;
   }
 }

 try {
   const engine = await engineReady();
   if (!engineSyncWatched) {
     engineSyncWatched = true;
     let lastSyncError = '';
     engine.on((s) => {
       const message = s && s.syncError ? s.syncError : '';
       if (message && message !== lastSyncError) showToast(message);
       lastSyncError = message;
     });
   }
   // A token sweep is a different deposit builder: mint, token account and
   // token program. The pill carries what the watcher measured.
   const result = inc.kind === 'spl' && inc.mint
     ? await engine.shieldToken({ mint: inc.mint })
     : await engine.shield(inc.amount);
   const signature = result?.signature;
   // The engine sweeps what the chain holds, which can differ from the estimate
   // the pill showed. Report the number that actually moved.
   const sweptAmount = Number.isFinite(result?.amount) ? result.amount : inc.amount;
   const sweptToken = result?.symbol || inc.token;
   const price = sweptToken === 'SOL' ? (window.vantaPortfolio?.solPriceUsd ?? walletState.tokens.SOL?.usdRate ?? 0) : 0;
   const sweptUsd = +(sweptAmount * price).toFixed(2);

   if (layer) layer.classList.add('is-sweeping-up');
   if (shell) shell.classList.remove('has-incoming');

   recordHistory({
     id: `tx-${Date.now()}`,
     type: 'receive',
     title: `Swept ${sweptAmount} ${sweptToken}`,
     time: 'Just now',
     at: Date.now(),
     amount: `+${sweptAmount} ${sweptToken}`,
     usdValue: sweptUsd ? `$${sweptUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '',
     counterparty: inc.from,
     fee: 'Sponsored',
     txHash: signature,
     explorerUrl: getExplorerUrl(signature),
     status: 'Done',
   });

   // The deposit is on chain. Record it before the read, which may fail.
   window.vantaNoteShieldedDeposit?.({
     signature,
     address: walletState.fullAddress,
     amount: sweptAmount,
     symbol: sweptToken,
     mint: inc.kind === 'spl' ? inc.mint : null,
   });

   walletState.pendingIncoming = { active: false };
   savePendingIncoming();
   if (layer) {
     layer.classList.add('is-hidden');
     layer.setAttribute('aria-hidden', 'true');
   }
   const metaEl = document.getElementById('incomingSweepMeta');
   const usdEl = document.getElementById('incomingSweepUsd');
   if (metaEl) metaEl.textContent = '';
   if (usdEl) usdEl.textContent = '';

   // The baseline has to follow the sweep down in the same breath. Left to the
   // next poll, a deposit arriving in between would look like a drop and be
   // recorded as a spend instead of an arrival.
   const readBalance = window.vantaPublicBalance;
   if (typeof readBalance === 'function') {
     readBalance(walletState.fullAddress)
       .then((balance) => {
         if (Number.isFinite(balance)) writeDepositBaseline(walletState.fullAddress, balance);
       })
       .catch(() => {});
   }

   if (sweptUsd > 0) spawnBalanceDeltaChip(sweptUsd);
   window.vantaRefreshPortfolio?.();
   // The sweep is confirmed; the private read is a separate job that may still
   // be failing. Do not promise a balance the client cannot read.
   showToast(`Swept ${sweptAmount} ${sweptToken}.`);
   // A second token may have arrived while this one was sweeping.
   checkForTokenDeposit();
 } catch (err) {
   console.error('[vanta] sweep failed:', err);
   showToast(err?.message || 'The sweep failed');
 } finally {
   resetButton();
 }
 }

 /**
 * Record a completed transaction once, in the encrypted on-device store.
 * The history sheet reads the same array, so a restart no longer loses receipts.
 */
 function recordHistory(row) {
 if (!row) return;
 if (window.vantaHistory) {
 window.vantaHistory.add(row);
 walletState.history = window.vantaHistory.rows;
 } else {
 walletState.history.unshift(row);
 }
 }

 /**
 * A sweep whose wallet reply was lost is written down before signing. Ask the
 * chain whether that deposit landed, and give it the row it earned.
 */
 async function collectRecoveredDeposit() {
 const engine = await engineReady().catch(() => null);
 if (!engine || typeof engine.recoverPendingDeposit !== 'function') return;
 const recovered = await engine.recoverPendingDeposit().catch(() => null);
 if (!recovered?.signature) return;
 window.vantaNoteShieldedDeposit?.({
 signature: recovered.signature,
 address: window.vantaWalletAddress || '',
 amount: recovered.amount,
 symbol: recovered.symbol,
 mint: recovered.mint || null,
 });
 const price = window.vantaPortfolio?.solPriceUsd ?? 0;
 recordHistory({
 id: `tx-${Date.now()}`,
 type: 'receive',
 title: `Swept ${recovered.amount} ${recovered.symbol}`,
 time: 'Earlier',
 at: Date.now(),
 amount: `+${recovered.amount} ${recovered.symbol}`,
 usdValue: price ? `$${(recovered.amount * price).toFixed(2)}` : '',
 counterparty: 'Deposit',
 fee: 'Sponsored',
 txHash: recovered.signature,
 explorerUrl: getExplorerUrl(recovered.signature),
 status: 'Done',
 });
 showToast('Your earlier sweep landed');
 window.vantaRefreshPortfolio?.();
 }

 // ── Deposit detection ─────────────────────────────────────────────────────
 // The public address is an inbox, so a rising balance is the only signal that
 // a sweep is due. Polled rather than subscribed: one plain RPC read is the
 // whole requirement, and it has to work before the engine has initialised.
 //
 // The baseline is what the balance was when we last looked, persisted so a
 // reload neither invents a deposit nor forgets one that is still waiting.
 const PUBLIC_BASELINE_KEY = 'vanta-public-baseline';
 const DEPOSIT_POLL_MS = 20000;
 const MIN_DEPOSIT_SOL = 0.000001;

 let depositPollTimer = null;
 let depositCheckBusy = false;
 let tokenCheckBusy = false;
 const MIN_TOKEN_DEPOSIT = 0.000001;

 // A token that arrives at the inbox is just as much of a deposit as SOL, and
 // stays public until it is swept. Surface it through the same pill, one asset
 // at a time, and let the sweep route to the token deposit.
 async function checkForTokenDeposit() {
 const address = walletState.fullAddress;
 const fetchHoldings = window.vantaFetchHoldings;
 const rpcUrl = window.vantaRpcUrl;
 if (!address || typeof fetchHoldings !== 'function' || !rpcUrl || tokenCheckBusy) return;
 const waiting = walletState.pendingIncoming;
 if ((waiting?.active && waiting.kind !== 'spl') || isSweepingIncoming) return;
 tokenCheckBusy = true;
 try {
 const holdings = await fetchHoldings({ owner: address, rpcUrl });
 const rows = holdings.tokens || [];

 // The saved token arrival is an estimate from an earlier read. If the chain
 // no longer has it, it was swept or spent and the pill must go.
 if (waiting?.active && waiting.mint) {
 const current = rows.find((token) => token.mint === waiting.mint);
 if (!current) {
 walletState.pendingIncoming = { active: false };
 savePendingIncoming();
 renderIncomingSweepLayer();
 return;
 }
 }

 const row = [...rows]
 .filter((token) => token.amount >= MIN_TOKEN_DEPOSIT)
 .sort((a, b) => b.amount - a.amount)[0];
 if (!row) return;
 const known = window.vantaKnownTokenSymbol?.(row.mint);
 const token = known || `${row.mint.slice(0, 4)}…`;
 const usdValue = known === 'USDT' || known === 'USDC' ? row.amount : 0;
 walletState.pendingIncoming = {
 active: true,
 kind: 'spl',
 token,
 mint: row.mint,
 decimals: row.decimals,
 amount: row.amount,
 usdValue,
 from: 'Deposit',
 at: Date.now(),
 };
 savePendingIncoming();
 renderIncomingSweepLayer();
 showToast(`${row.amount} ${token} arrived`);
 maybeAutoSweep();
 } catch (err) {
 console.warn('[vanta] token deposit check failed:', err?.message || err);
 } finally {
 tokenCheckBusy = false;
 }
 }

 function readDepositBaseline(address) {
 try {
 const stored = JSON.parse(localStorage.getItem(PUBLIC_BASELINE_KEY) || 'null');
 if (stored && stored.address === address && Number.isFinite(stored.balance)) return stored.balance;
 } catch (e) {}
 return null;
 }

 function writeDepositBaseline(address, balance) {
 try {
 localStorage.setItem(PUBLIC_BASELINE_KEY, JSON.stringify({ address, balance }));
 } catch (e) {}
 }

 // The saved arrival is an estimate from the last read, so it drifts: another
 // wallet on this device, a sweep that already happened, or a spend out of the
 // address all leave a record that can never be swept. The chain decides.
 function reconcilePendingIncoming(address, balance) {
 const waiting = walletState.pendingIncoming;
 if (!waiting || !waiting.active) return;
 // A token arrival is measured in the token's units, not SOL. The token
 // watcher validates it against the holdings it read.
 if (waiting.kind === 'spl') return;
 // A record with no address came from a build before arrivals were scoped.
 // It cannot be proven to belong to this wallet, so it must not survive a
 // wallet switch. New records always carry one (see savePendingIncoming).
 const belongsElsewhere = waiting.address !== address;
 const nothingThere = balance < MIN_DEPOSIT_SOL;
 const overstates = waiting.amount > balance;
 if (!belongsElsewhere && !nothingThere && !overstates) return;

 if (belongsElsewhere || nothingThere) {
 walletState.pendingIncoming = { active: false };
 } else {
 const rate = walletState.tokens.SOL?.usdRate || 0;
 walletState.pendingIncoming = {
 ...waiting,
 amount: +balance.toFixed(9),
 usdValue: +(balance * rate).toFixed(2),
 };
 }
 savePendingIncoming();
 renderIncomingSweepLayer();
 }

 async function checkForDeposit() {
 const address = walletState.fullAddress;
 const readBalance = window.vantaPublicBalance;
 if (!address || typeof readBalance !== 'function' || depositCheckBusy) return;
 depositCheckBusy = true;
 try {
 const balance = await readBalance(address);
 if (!Number.isFinite(balance)) return;

 const previous = readDepositBaseline(address);
 if (previous === null) {
 // First look on this device: what is already there is the starting point,
 // not a deposit that just landed. A saved arrival from an earlier session
 // still has to be checked against it, or a refresh keeps claiming money the
 // address no longer holds.
 reconcilePendingIncoming(address, balance);
 writeDepositBaseline(address, balance);
 return;
 }

 reconcilePendingIncoming(address, balance);

 const delta = +(balance - previous).toFixed(9);
 if (delta < 0) {
 // Spent, or already swept: the baseline follows the wallet down.
 writeDepositBaseline(address, balance);
 return;
 }
 if (delta < MIN_DEPOSIT_SOL) return; // dust waits for the next arrival

 const rate = walletState.tokens.SOL?.usdRate || 0;
 const waiting = walletState.pendingIncoming;
 // A token arrival is measured in the token's units and must never be added
 // to a SOL delta. Only a pending SOL arrival carries over.
 const carried = waiting && waiting.active && waiting.kind !== 'spl' ? waiting.amount : 0;
 const amount = +((carried + delta)).toFixed(9);
 walletState.pendingIncoming = {
 active: true,
 token: 'SOL',
 amount,
 usdValue: +(amount * rate).toFixed(2),
 from: 'Deposit',
 at: Date.now(),
 };
 writeDepositBaseline(address, balance);
 savePendingIncoming();
 renderIncomingSweepLayer();
 showToast(`${amount} SOL arrived`);
 maybeAutoSweep();
 } catch (err) {
 console.warn('[vanta] deposit check failed:', err?.message || err);
 } finally {
 depositCheckBusy = false;
 checkForTokenDeposit();
 }
 }

 function startDepositWatcher() {
 if (depositPollTimer) return;
 // The balance reader lives on the engine module, which loads after this
 // script runs; checking before it arrives would silently skip the first look.
 engineReady()
 .then(checkForDeposit)
 .then(() => window.vantaBackfillShieldedDeposits?.())
 .catch((err) => console.warn('[vanta] deposit watcher cannot start:', err?.message || err));
 depositPollTimer = setInterval(checkForDeposit, DEPOSIT_POLL_MS);
 // A phone that was asleep while money arrived should notice on the way back.
 document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkForDeposit();
    // A private transfer lands as a note, not as a public balance change, so
    // the public poll cannot see it. Sync the shielded side on the way back
    // instead of making the user relaunch to receive.
    refreshPrivateBalance();
    window.vantaEngine?.sync?.()?.catch?.(() => {});
    maybeRefreshPortfolio();
  });
 }


 // The address everywhere in this page comes from the device key, not a
 // constant. The onboarded flag alone is not enough: a cleared store or a build
 // from before keys existed leaves a flag with nothing behind it.
 (async function bootIdentity() {
   try {
     const { currentWallet, addressChip } = await identityReady();
     const wallet = currentWallet();
     if (!wallet) {
       // A shared pot or gift is meant for people who are not on Vanta yet.
       // The share page renders without a wallet and carries the sign-up CTA,
       // so sending them straight to onboarding would hide the reason they
       // opened the link at all.
       if (hasShareLink()) {
         window.vantaNoWallet = true;
         renderShareLanding();
         return;
       }
       location.replace('./onboarding.html' + location.search);
       return;
     }
     walletState.fullAddress = wallet.publicKey;
     walletState.address = addressChip(wallet.publicKey);
     window.vantaWalletAddress = wallet.publicKey;
     // A share page painted before the key was found showed the sign-up
     // CTA; now that the wallet exists, the real one can pay.
     renderShareLanding();
     startDepositWatcher();
     // Derive X now so the handle, the header and the claim sheet all agree on
     // which identity a .vanta name belongs to.
     privateOwnerAddress();
     renderWalletIdentity();
     renderAvatars();
     syncBiometricSwitch();
     refreshPrivateBalance();
     // Devices that enabled alerts before the shielded address was registered
     // repair themselves here, without a new permission prompt.
     if (pushEnabled() && Notification.permission === 'granted') {
       syncPushSubscription().catch(() => {});
     }
     collectRecoveredDeposit();
     recoverClaimedHandle();
   } catch (err) {
     console.warn('[vanta] could not load the device identity:', err?.message || err);
   }
 })();

 function maybeRefreshPortfolio() {
   if (!window.vantaWalletAddress) return;
   window.vantaRefreshPortfolio?.();
 }

 // The balance cards read the shielded balance, and nothing used to start the
 // engine on a cold load: the cards showed "could not be read" until a sweep
 // happened to initialise it. Startup has to do it, once the device wallet and
 // the engine module are both present.
 let privateBoot = null;
 let privateWatch = false;

 // When a background sync finishes, the new notes are already in the engine.
 // Repainting from that change is what lets the card count up after a sweep
 // instead of waiting for a reload.
 function watchPrivateBalance() {
   const engine = window.vantaEngine;
   if (privateWatch || !engine?.on) return;
   privateWatch = true;
   const initial = engine.get?.() ?? {};
   let last = JSON.stringify([initial.privateSynced, initial.privateBalances ?? [], initial.syncError ?? '']);
   engine.on((s) => {
     if (!s) return;
     announceInboundNotes();
     // Balances cover the happy path; syncError covers the case where the
     // indexer stopped answering after a sweep and the card has to say so.
     const key = JSON.stringify([s.privateSynced, s.privateBalances ?? [], s.syncError ?? '']);
     if (key === last) return;
     last = key;
     maybeRefreshPortfolio();
   });
 }

 function refreshPrivateBalance() {
   if (!window.vantaWalletAddress || !window.vantaEngine) return;
   watchPrivateBalance();
   if (!privateBoot) {
     const boot = (async () => {
       try {
         await window.vantaEngine.init?.();
         await window.vantaEngine.sync?.();
         announceInboundNotes();
       } catch (err) {
         console.warn('[vanta] the private balance did not load:', err?.message || err);
       }
     })();
     privateBoot = boot.finally(() => { privateBoot = null; });
   }
   privateBoot.then(() => maybeRefreshPortfolio());
 }

 window.addEventListener('vanta-portfolio', (event) => paintPortfolio(event.detail));
 window.addEventListener('vanta-history-ready', () => {
   walletState.history = window.vantaHistory?.rows || [];
 });
 window.addEventListener('vanta-engine-ready', () => {
   syncBiometricSwitch();
   refreshPrivateBalance();
   collectRecoveredDeposit();
 });
 window.addEventListener('vanta-portfolio-ready', () => {
   syncBiometricSwitch();
   maybeRefreshPortfolio();
 });

 // iOS only starts audio from a gesture, so the first touch anywhere is the
 // unlock. The send path also unlocks, which covers a cold first send.
 document.addEventListener('pointerdown', () => vantaMotionAudio.unlockAudio(), { once: true, passive: true });
 paintLastPortfolio();
 // Never let the cover outlast a slow or failed read.
 setTimeout(revealApp, 7000);
 renderSwapUI(true);
 syncThemeSwitch();
 syncAutoSweepSwitch();
 renderWalletIdentity();
 renderAvatars();
 renderIncomingSweepLayer();
 // A deposit that arrived while the app was closed still has to be visible, and
 // still sweeps itself if the user asked for that.
 if (walletState.pendingIncoming.active) maybeAutoSweep();
 renderPotsStrip();
 syncSoundSwitch();
 syncBiometricSwitch();
 syncPushSwitch();
 if ('serviceWorker' in navigator) {
   navigator.serviceWorker.register('./sw.js').catch((err) => {
     console.warn('[vanta] the push worker did not register:', err?.message || err);
   });
 }
 loadPushConfig().catch(() => {});
 // A cold load of a pot or gift link runs this before the share module has
 // loaded, so the landing is painted again when that module arrives.
 window.addEventListener('vanta-shares-ready', renderShareLanding);
 renderShareLanding();
