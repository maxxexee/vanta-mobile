 // The engine is the largest chunk in the build. Start its download before the
 // small key modules are parsed, then await it in its usual place, so the two
 // overlap instead of running one after the other.
 let startEnginePrefetch = null;
 const enginePrefetch = new Promise((resolve) => {
   startEnginePrefetch = () => {
     import('./engine.js').then(resolve, (err) => resolve({ __engineError: err }));
   };
 });
 // The engine chunk is several megabytes. Fetching and parsing it during the
 // first paint is what made a cold open stutter on phones, so let the cover
 // paint first and only then compete for the main thread.
 requestAnimationFrame(() => setTimeout(startEnginePrefetch, 60));
 try {
 window.vantaIdentity = await import('../core/identity.js');
 } catch (err) {
 window.vantaIdentityError = err;
 console.error('[vanta] the key module did not load:', err);
 }
 window.dispatchEvent(new Event('vanta-identity-ready'));
 // Push subscribe proves the address with the same on-device key the name claim
 // and history reads use. Exposed here so the classic UI script has one global.
 try {
 window.vantaProof = await import('../core/identityProof.js');
 } catch (err) {
 window.vantaProofError = err;
 console.error('[vanta] the proof module did not load:', err);
 }
 // Share links: a pot's address and a gift's claim key are derived and read
 // here, so the classic UI script never has to duplicate the HMAC or the URL.
 try {
  window.vantaShares = await import('../core/shareKeys.js');
 } catch (err) {
  window.vantaSharesError = err;
  console.error('[vanta] the share key module did not load:', err);
 }
 // The classic script paints before this module finishes, so a pot or gift
 // link opened on a cold load is only parsed once this fires.
 window.dispatchEvent(new Event('vanta-shares-ready'));
 // The Receive sheet draws a real QR of the address. qrcode's browser build
 // paints into a canvas, so the classic UI script gets one global instead of
 // carrying its own encoder.
 try {
  const qr = await import('qrcode');
  window.vantaQRCode = qr.default || qr;
 } catch (err) {
  window.vantaQRCodeError = err;
  console.error('[vanta] the QR module did not load:', err);
 }
 window.dispatchEvent(new Event('vanta-qr-ready'));
 // Before the engine chunk: the deposit ledger reads through this store, and
 // loading it after several megabytes would leave an early read with nothing.
 try {
 window.vantaSealed = await import('../core/sealedStore.js');
 } catch (err) {
 window.vantaSealedError = err;
 console.error('[vanta] the sealed store module did not load:', err);
 }
 window.dispatchEvent(new Event('vanta-sealed-ready'));
 try {
 window.vantaCreateBackup = (await import('../core/backup.js')).createBackup;
 } catch (err) {
 window.vantaBackupError = err;
 console.error('[vanta] the backup module did not load:', err);
 }
 window.dispatchEvent(new Event('vanta-backup-ready'));
 try {
 const engineModule = await enginePrefetch;
 if (engineModule?.__engineError) throw engineModule.__engineError;
 window.vantaEngine = engineModule.engine;
 window.vantaPublicBalance = engineModule.publicBalance;
 } catch (err) {
 window.vantaEngineError = err;
 console.error('[vanta] the privacy engine did not load:', err);
 }
 window.dispatchEvent(new Event('vanta-engine-ready'));
 try {
 window.vantaNames = await import('../core/names.js');
 } catch (err) {
 window.vantaNamesError = err;
 console.error('[vanta] the handle registry module did not load:', err);
 }
 window.dispatchEvent(new Event('vanta-names-ready'));
 try {
 const { loadHistory, saveHistory, clearHistory } = await import('../core/localHistory.js')
 const rows = loadHistory()
 window.vantaHistory = {
 rows,
 add: (row) => {
 if (!row) return
 rows.unshift(row)
 saveHistory(rows)
 },
 clear: () => {
 rows.length = 0
 clearHistory()
 },
 }
 window.dispatchEvent(new Event('vanta-history-ready'))
 } catch (err) {
 window.vantaHistoryError = err
 console.error('[vanta] the history store did not load:', err)
 }
 try {
 const biometric = await import('../core/biometric.js')
 window.vantaBiometrics = {
 available: biometric.canConfirmWithBiometrics(),
 confirm: biometric.confirmSpend,
 }
 } catch (err) {
 window.vantaBiometricsError = err
 window.vantaBiometrics = { available: false, confirm: null }
 console.error('[vanta] the biometric gate did not load:', err)
 }
 try {
 const portfolio = await import('../core/portfolio.js')
 const engineModule = await import('./engine.js')
 const nativeMint = '11111111111111111111111111111111'
 const amountFor = (rows, mint) =>
 rows.filter((row) => row.mint === mint).reduce((sum, row) => sum + row.amount, 0)

 window.vantaUsdtMint = portfolio.USDT_MINT
 window.vantaKnownTokenSymbol = portfolio.knownTokenSymbol
 window.vantaFetchHoldings = portfolio.fetchHoldings
 window.vantaRpcUrl = engineModule.rpcUrl

 // A sweep builds and relays a deposit, but the SDK does not hand back the
 // output note: the wallet only learns about it when the indexer returns it.
 // With the indexer down, a confirmed deposit would otherwise be invisible.
 // This ledger records what actually reached the pool, so the cards can show
 // it as shielded but not yet spendable.
 const SHIELDED_DEPOSITS_KEY = 'vanta-shielded-deposits'
 // The ledger names amounts, so it is sealed like the history store. An older
 // build wrote it as plain JSON; that copy is read once and rewritten sealed.
 function readShieldedDeposits() {
 const sealed = window.vantaSealed;
 if (sealed) {
 const rows = sealed.readSealed(SHIELDED_DEPOSITS_KEY)
 if (Array.isArray(rows)) return rows
 }
 try {
 const legacy = JSON.parse(localStorage.getItem(SHIELDED_DEPOSITS_KEY) || '[]')
 if (Array.isArray(legacy) && legacy.length) {
 if (sealed) sealed.writeSealed(SHIELDED_DEPOSITS_KEY, legacy)
 return legacy
 }
 } catch (err) {
 return []
 }
 return []
 }
 function writeShieldedDeposits(rows) {
 if (!window.vantaSealed) return
 window.vantaSealed.writeSealed(SHIELDED_DEPOSITS_KEY, rows)
 }
 window.vantaNoteShieldedDeposit = (row) => {
 if (!row?.signature || !Number.isFinite(row.amount)) return
 const rows = readShieldedDeposits().filter((entry) => entry.signature !== row.signature)
 rows.unshift({
 signature: row.signature,
 address: row.address || window.vantaWalletAddress || '',
 amount: row.amount,
 symbol: row.symbol || 'SOL',
 mint: row.mint || null,
 at: Date.now(),
 })
 writeShieldedDeposits(rows.slice(0, 50))
 }

 // One scan per session, only while the private read is unavailable. This is
 // what makes a sweep that happened before this build existed show up: the
 // deposit is on chain, so the chain can still name it.
 const DEPOSIT_BACKFILL_KEY = 'vanta-deposit-backfill'
 const DEPOSIT_PARTIAL_KEY = 'vanta-shielded-deposits-partial'
 window.vantaBackfillShieldedDeposits = async () => {
 const owner = window.vantaWalletAddress || ''
 if (!owner) return 0
 const seenKey = `${DEPOSIT_BACKFILL_KEY}:${owner}`
 try {
 if (sessionStorage.getItem(seenKey)) return 0
 } catch (err) {}
 if (window.vantaEngine?.get?.().privateSynced) return 0

 let rows = []
 let incomplete = true
 try {
 const { listLandedDeposits } = await import('../core/pendingShield.js')
 const scan = await listLandedDeposits({ rpcUrl: engineModule.rpcUrl, depositor: owner })
 rows = scan.deposits
 incomplete = scan.incomplete
 } catch (err) {
 console.warn('[vanta] could not scan for earlier deposits:', err?.message || err)
 return 0
 }
 if (incomplete) {
 console.warn('[vanta] the deposit scan was rate limited; it will retry on the next load')
 }

 for (const row of rows) {
 window.vantaNoteShieldedDeposit({
 signature: row.signature,
 address: owner,
 amount: row.amount,
 symbol: row.mint
 ? portfolio.knownTokenSymbol(row.mint) || `${row.mint.slice(0, 4)}…`
 : 'SOL',
 mint: row.mint,
 })
 }
 // Cache only a complete scan, so a throttled pass cannot freeze an
 // understated total for the rest of the session.
 try {
 if (incomplete) localStorage.setItem(DEPOSIT_PARTIAL_KEY, '1')
 else localStorage.removeItem(DEPOSIT_PARTIAL_KEY)
 } catch (err) {}
 if (!incomplete) {
 try {
 sessionStorage.setItem(seenKey, '1')
 } catch (err) {}
 }
 if (rows.length) await window.vantaRefreshPortfolio()
 return rows.length
 }

 window.vantaRefreshPortfolio = async () => {
 const owner = window.vantaWalletAddress || ''
 if (!owner) return null
 const engineState = window.vantaEngine?.get?.() ?? {}
 // The indexer decides from here on: once a read succeeds its numbers are the
 // truth and the local ledger has done its job.
 if (engineState.privateSynced && readShieldedDeposits().length) writeShieldedDeposits([])
 // Price and holdings are independent reads. Running them together keeps the
 // slow one from adding its timeout on top of the other before anything paints.
 const holdingsTask = portfolio
 .fetchHoldings({ owner, rpcUrl: engineModule.rpcUrl })
 .then((value) => ({ value, error: '' }))
 .catch((err) => ({ value: null, error: err?.message || String(err) }))
 const [held, price] = await Promise.all([holdingsTask, portfolio.solPriceUsd()])
 const holdings = held.value
 const holdingsError = held.error
 const privateRows = Array.isArray(engineState.privateBalances) ? engineState.privateBalances : []
 const privateSol = amountFor(privateRows, nativeMint)
 const privateUsdt = amountFor(privateRows, portfolio.USDT_MINT)
 const publicSol = holdings ? holdings.sol : (Number.isFinite(engineState.publicBalance) ? engineState.publicBalance : null)
 const publicTokens = holdings?.tokens ?? []
 // This wallet is the shielded balance. The public address is an inbox that
 // sweeps into it, so its balance is never the user's balance and is never
 // added here. Without a pool read there is no number to show: not zero, and
 // not the inbox.
 const privateReadable =
 Boolean(engineState.privateSynced) ||
 (Boolean(engineState.privateStale || engineState.privateCached) && privateRows.length > 0)
 const privateLoading =
 !engineState.initialized &&
 !engineState.privateSynced &&
 !engineState.error &&
 !engineState.syncError &&
 !window.vantaEngineError
 // Only consulted while the private read is unavailable. Cleared the moment
 // a sync succeeds, so this can never double count.
 const ledger = privateReadable ? [] : readShieldedDeposits().filter((row) => row.address === owner)
 const pendingSol = +ledger
 .filter((row) => !row.mint || row.mint === nativeMint)
 .reduce((sum, row) => sum + row.amount, 0)
 .toFixed(9)
 const pendingUsdt = +ledger
 .filter((row) => row.mint === portfolio.USDT_MINT)
 .reduce((sum, row) => sum + row.amount, 0)
 .toFixed(9)
 const pendingSync = !privateReadable && ledger.length > 0
 let pendingPartial = false
 try {
 pendingPartial = pendingSync && localStorage.getItem(DEPOSIT_PARTIAL_KEY) === '1'
 } catch (err) {}
 // A live read that has nothing yet must not wipe the balance the last launch
 // painted. Until the engine answers, the saved read stays on screen and the
 // note says it is updating.
 const fallback = !privateReadable && !pendingSync ? window.vantaLastPortfolio?.(owner) : null
 const sol = privateReadable ? privateSol : pendingSync ? pendingSol : fallback?.sol ?? null
 const usdt = privateReadable ? privateUsdt : pendingSync ? pendingUsdt : fallback?.usdt ?? null
 // The second card is not Tether-only: a wallet whose only token is USDC had
 // no card at all. Prefer USDT when it exists, otherwise show the largest
 // other private token. An unknown mint still gets a card so its money is
 // visible, labelled by the mint instead of being silently dropped.
 const tokenRows = privateReadable ? privateRows : pendingSync ? ledger : []
 const tokenRow =
 tokenRows.find((row) => row.mint === portfolio.USDT_MINT && row.amount > 0) ||
 tokenRows
 .filter((row) => row.mint && row.mint !== nativeMint && row.amount > 0)
 .sort((a, b) => b.amount - a.amount)[0] ||
 null
 const stableTokenUsd = tokenRows
 .filter((row) => row.mint && row.mint !== nativeMint && portfolio.STABLE_TOKEN_MINTS.has(row.mint))
 .reduce((sum, row) => sum + row.amount, 0)
 const tokenSymbol = tokenRow
 ? portfolio.knownTokenSymbol(tokenRow.mint) || tokenRow.symbol || `${tokenRow.mint.slice(0, 4)}…`
 : ''
 const token = tokenRow
 ? {
 mint: tokenRow.mint,
 symbol: tokenSymbol,
 amount: tokenRow.amount,
 usd: portfolio.STABLE_TOKEN_MINTS.has(tokenRow.mint) ? tokenRow.amount : null,
 name: tokenRow.mint === portfolio.USDT_MINT ? 'Tether' : tokenSymbol === 'USDC' ? 'USD Coin' : 'Token',
 }
 : fallback?.token ?? null
 const stableUsdTotal = tokenRow ? stableTokenUsd : fallback?.token?.usd ?? 0
 const priced = sol != null && price != null
 const snapshot = {
 at: Date.now(),
 owner,
 sol,
 usdt,
 privateSol,
 privateUsdt,
 pendingSync,
 pendingPartial,
 pendingDeposits: ledger.length,
 publicSol,
 publicTokens,
 solPriceUsd: price,
 totalUsd: priced ? sol * price + stableUsdTotal : fallback?.totalUsd ?? null,
 token,
 privateReadable,
 privateSynced: Boolean(engineState.privateSynced),
 privateStale: Boolean(engineState.privateStale || fallback),
 privateCached: Boolean(engineState.privateCached || fallback),
 privateLoading: privateLoading || Boolean(fallback),
 privateError: engineState.syncError || engineState.error || '',
 holdingsError,
 }
 window.vantaPortfolio = snapshot
 window.dispatchEvent(new CustomEvent('vanta-portfolio', { detail: snapshot }))
 return snapshot
 }
 } catch (err) {
 window.vantaPortfolioError = err
 console.error('[vanta] the portfolio reader did not load:', err)
 }
 // The classic script boots before this module finishes, so it waits for this
 // event instead of reading a function that does not exist yet.
 window.dispatchEvent(new Event('vanta-portfolio-ready'))
