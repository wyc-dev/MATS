// All words on the screen, in English and Traditional Chinese (Taiwan).
// Plain words only: someone who never traded must understand every line.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'en' | 'zh';

const TEXT = {
  // Header
  settings: ['Settings', '設定'],
  turnOff: ['Turn MATS off', '關閉 MATS'],
  language: ['Language', '語言'],
  theme: ['Appearance', '外觀'],
  dark: ['Dark', '深色'],
  light: ['Light', '淺色'],
  start: ['Start', '開始'],
  pause: ['Pause', '暫停'],
  cancel: ['Cancel', '取消'],
  close: ['Close', '關閉'],
  save: ['Save', '儲存'],
  saved: ['Saved', '已儲存'],
  retry: ['Try again', '再試一次'],
  next: ['Next', '下一頁'],
  previous: ['Previous', '上一頁'],

  // Tabs on a phone
  tabTrade: ['Trade', '交易'],
  tabAi: ['AI', 'AI'],
  tabTrend: ['Trend', '走勢'],
  tabResults: ['Results', '成績'],

  // What MATS is doing now
  loadingTitle: ['Connecting to MATS…', '正在連接 MATS…'],
  offlineTitle: ['MATS is not running', 'MATS 沒有在執行'],
  offlineText: ['To start it, {how}. This page then connects by itself.', '要啟動它，請{how}。本頁會自動連上。'],
  startByFile: ['open the MATS folder and double-click “{file}”', '開啟 MATS 資料夾，按兩下「{file}」'],
  startByCommand: ['run “npm start” in the MATS folder', '在 MATS 資料夾執行「npm start」'],
  setupTitle: ['Let MATS trade for you', '讓 MATS 替你交易'],
  setupText: ['You begin with {money} of practice money. No real money is used.', '一開始使用 {money} 練習金，不會動用真錢。'],
  stepAi: ['Connect an AI', '連接 AI'],
  noAi: ['No AI connected', '尚未連接 AI'],
  stepAiText: ['It makes the decisions. Your Google, ChatGPT or Claude sign-in is enough.', '由它做決定。用 Google、ChatGPT 或 Claude 帳號登入就可以。'],
  stepAiDone: ['{name} is connected', '已連接{name}'],
  stepAiChecking: ['Checking which AI you have…', '正在檢查你有哪些 AI…'],
  stepMarket: ['Pick a market', '選擇市場'],
  moreMarkets: ['More…', '更多…'],
  stepMarketText: ['What MATS may trade: Bitcoin, Nvidia, the 500 large US companies…', 'MATS 可以交易什麼：比特幣、輝達、美國 500 大企業…'],
  stepMarketSlow: ['These two together are what was tested.', '這兩個一起用，才是測試過的組合。'],
  stepStart: ['Press Start', '按下「開始」'],
  stepStartText: ['The AI looks every {n} minutes and trades only when it sees a good chance.', 'AI 每 {n} 分鐘看一次市場，看到好機會才會交易。'],
  stepStartSlow: ['MATS looks at the long trend now, and then every Monday.', 'MATS 現在就看長期走勢，之後每週一再看一次。'],
  change: ['Change', '更換'],
  thinkingTitle: ['The AI team is studying {markets}', 'AI 團隊正在分析{markets}'],
  thinkingTime: ['{time} so far', '已用 {time}'],
  thinkingLast: ['the last look took {time}', '上一次用了 {time}'],
  phase1: ['Study', '分析'],
  phase2: ['Question', '質疑'],
  phase3: ['Decide', '決定'],
  phase4: ['Safety check', '安全檢查'],
  waitingTitle: ['Next look in {time}', '{time}後再看市場'],
  waitingSoon: ['The next look starts now', '即將開始下一次分析'],
  waitingText: ['MATS is running. The AI last looked {ago}.', 'MATS 執行中，AI 在{ago}看過市場。'],
  waitingFirst: ['MATS is running.', 'MATS 執行中。'],
  lookNow: ['Look now', '現在就看'],
  pausedTitle: ['Paused', '已暫停'],
  pausedText: ['MATS opens no new trades and uses none of your AI quota.', 'MATS 不會開新交易，也不會使用你的 AI 額度。'],
  pausedTrades: ['Open trades keep their stop-loss and target.', '進行中的交易仍保留停損和停利。'],
  finishingTitle: ['Pausing. The AI finishes this look first', '暫停中，AI 先完成這一次分析'],
  finishingText: ['No new trade will be opened.', '不會再開新交易。'],
  aiNeededTitle: ['The AI team needs an AI', 'AI 團隊需要一個 AI'],
  aiLostTitle: ['Your AI is not connected', '你的 AI 沒有連上'],
  aiLostText: ['{name}: {state}. The AI cannot decide anything until it is back.', '{name}：{state}。連上之前，AI 無法做任何決定。'],
  aiLostButton: ['Connect the AI', '連接 AI'],
  noMarketTitle: ['No market is chosen', '還沒有選擇市場'],
  noMarketText: ['MATS has nothing to trade. Pick at least one market.', 'MATS 沒有可以交易的市場，請至少選一個。'],
  slowTitle: ['Running, slow and steady', '執行中：慢慢來'],
  slowFirst: ['Reading the long trend…', '正在看長期走勢…'],
  slowText: ['The next look at the long trend: {date}. Stop-loss and target are watched all the time.', '下次看長期走勢：{date}。停損和停利隨時都在看管。'],
  limitDaily: [
    'The last day cost {pct} of the account, which is the limit. MATS opens nothing new until that has passed.',
    '過去一天虧損達到上限（帳戶的 {pct}），MATS 先不開新交易，過了之後會自動繼續。',
  ],
  limitUnknown: [
    'Hyperliquid did not tell what the last day won or lost, so MATS opens nothing new for now.',
    '暫時查不到過去一天的損益，所以 MATS 先不開新交易。',
  ],
  limitFallTitle: ['MATS has paused itself', 'MATS 已自動暫停'],
  limitFallText: ['The account fell {pct} from its best moment. Think it over before you press Start.', '帳戶從最高點下跌了 {pct}。想清楚再按「開始」。'],

  // How MATS trades
  wayQuestion: ['How should MATS trade?', '你想怎麼交易？'],
  wayTitle: ['How MATS trades', '交易方式'],
  way_trend: ['Slow and steady', '慢慢來'],
  wayText_trend: ['Goes with the long trend. About one trade a month.', '跟著長期走勢走，大約一個月交易一次。'],
  wayNeeds_trend: ['No AI needed', '不需要 AI'],
  wayProof_trend: [
    'On the prices of 2008 to 2026 it earned money, but once lost 22% on the way. No promise for the future.',
    '用 2008 到 2026 年的價格測試：有賺，但中途最多虧過 22%。不保證未來。',
  ],
  way_ai: ['AI team', 'AI 團隊'],
  wayText_ai: ['Looks at the market every few minutes and makes short trades.', '每幾分鐘看一次市場，做短線交易。'],
  wayNeeds_ai: ['Needs your Google, ChatGPT or Claude account', '需要你的 Google、ChatGPT 或 Claude 帳號'],
  wayProof_ai: ['Not proven to earn money yet. Try it with practice money.', '還沒有證明能賺錢，請先用練習金試試。'],
  wayChangeTitle: ['Change how MATS trades', '更換交易方式'],
  wayChangeClose: ['Your {n} open trades are closed first, at the market price.', '會先以市價平倉你的 {n} 筆交易。'],
  wayUse: ['Use “{way}”', '使用「{way}」'],
  wayChanged: ['MATS now trades this way: {way}', '已改用「{way}」'],
  risk: ['How careful?', '要多小心？'],
  risk_calm: ['Careful', '穩健'],
  risk_balanced: ['Balanced', '平衡'],
  risk_bold: ['Bold', '積極'],
  riskLoss: ['A wrong trade costs about {money} at most.', '看錯一次，最多約虧 {money}。'],
  riskOwn: ['You have set your own amounts.', '目前使用你自訂的金額。'],
  riskSelf: ['Set it yourself', '自己調整'],

  // The long trend
  trendTitle: ['The long trend', '長期走勢'],
  trendText: ['Every Monday: is the price higher or lower than it was?', '每週一看一次：現在的價格比以前高還是低？'],
  trend_month: ['1 month ago', '1 個月前'],
  trend_quarter: ['3 months ago', '3 個月前'],
  trend_year: ['1 year ago', '1 年前'],
  trendUp: ['higher', '較高'],
  trendDown: ['lower', '較低'],
  trendSame: ['the same', '相同'],
  trendNone: ['not known', '沒有資料'],
  trendRule: [
    'MATS trades when at least two of the three agree. Shares and indices are only bought: it never bets on their fall.',
    '三個答案至少兩個相同，MATS 才會交易。股票和指數只做看漲，不做看跌。',
  ],
  trendOver: ['The trade of this week is over. MATS looks again on Monday.', '這週的交易已經結束，下週一再看。'],
  trendRefused: ['The trade could not be opened: {why}. MATS tries again by itself.', '沒有開倉成功：{why}。MATS 會自動再試。'],
  trendUntested: [
    'This way was tested with the 500 large US companies and Bitcoin together. With other markets it is not proven.',
    '這個方法是用「美國 500 大企業指數」加「比特幣」測試的，換成其他市場就沒有證明過。',
  ],
  trendUseTested: ['Use these two', '改用這兩個'],
  trendWhy: ['The price now: {parts}.', '現在的價格：{parts}。'],
  trendHigher: ['higher than {then}', '比 {then}高'],
  trendLower: ['lower than {then}', '比 {then}低'],
  trendTurned: ['The long trend has turned.', '長期走勢已經反轉。'],
  noteMajority: ['Most of the team chose: {action}.', '多數成員的選擇：{action}。'],
  noteChecked: ['Checked {n} opinions and found no mistake.', '檢查了 {n} 份意見，沒有發現錯誤。'],
  noteNothing: ['Gave no reason.', '沒有說明理由。'],

  // Money
  practiceAccount: ['Practice account', '練習帳戶'],
  realAccount: ['Real account', '真實帳戶'],
  moneyKind: ['Practice or real money', '練習或真錢'],
  practice: ['Practice', '練習'],
  realMoney: ['Real money', '真錢'],
  freeToUse: ['Free to use', '可用金額'],
  inTrades: ['In open trades', '交易中'],
  resultSoFar: ['Won or lost so far', '目前損益'],
  balanceUnknown: ['Hyperliquid did not answer. It is asked again by itself.', 'Hyperliquid 沒有回應，會自動再次查詢。'],
  controlPeriod: ['The AI looks at the market', 'AI 看市場的頻率'],
  controlPeriodValue: ['every {n} min', '每 {n} 分鐘'],
  controlPeriodHelp: ['One look asks your AI about 20 questions: looking more often uses up its quota sooner.', '每看一次大約問 AI 20 個問題，越頻繁，額度越快用完。'],
  controlSize: ['Size of each trade', '每筆交易的金額'],
  controlSizeHelp: ['{pct} of your account.', '帳戶的 {pct}。'],
  controlSizeMin: ['{pct} of your account, but never less than Hyperliquid’s minimum of $10.', '帳戶的 {pct}，但不會低於 Hyperliquid 的最低 $10。'],
  controlLeverage: ['Leverage', '槓桿'],
  controlLeverageHelp: [
    'Each trade then needs a deposit of about {money}. Higher leverage: smaller deposit, but force-closed sooner.',
    '每筆約需 {money} 保證金。槓桿越高，保證金越少，但越快被強制平倉。',
  ],
  controlLimit: ['Limit for all trades together', '所有交易的合計上限'],
  controlLimitHelp: ['Deposits up to {pct} of your account. Above that, nothing new is opened.', '保證金最多佔帳戶 {pct}，超過就不再開新交易。'],
  notSaved: ['Not saved: {why}', '沒有儲存：{why}'],

  // Markets
  marketsTitle: ['Markets MATS may trade', 'MATS 可以交易的市場'],
  marketsCount: ['{n} of 10', '{n} / 10'],
  marketsNone: ['None yet. Add one below.', '還沒有，從下面加入。'],
  marketsAdd: ['Add a market', '加入市場'],
  search: ['Search: Bitcoin, Nvidia, gold…', '搜尋：比特幣、輝達、黃金…'],
  searchNone: ['Nothing found for “{q}”.', '找不到「{q}」。'],
  marketsFailed: ['The market list did not load.', '市場清單沒有載入。'],
  marketsLoading: ['Loading markets…', '正在載入市場…'],
  catAll: ['Popular', '熱門'],
  crypto: ['Crypto', '加密貨幣'],
  stocks: ['Shares', '股票'],
  indices: ['Indices', '指數'],
  commodities: ['Commodities', '商品'],
  fx: ['Currencies', '外匯'],
  add: ['Add', '加入'],
  added: ['Added', '已加入'],
  remove: ['Remove', '移除'],
  removeMarket: ['Remove {name}', '移除{name}'],
  removeWithTrade: ['There is an open trade in this market. It stays open, and MATS keeps watching it until it is closed.', '這個市場還有進行中的交易。交易會保留，MATS 會繼續看管直到平倉。'],
  hasTrade: ['Open trade', '交易中'],
  showChart: ['Show the chart of {name}', '顯示{name}的走勢圖'],
  showMore: ['Show more', '顯示更多'],
  fees: ['Fees {money} per $100', '每 $100 手續費 {money}'],
  marketsFull: ['Ten is the most. Remove one first.', '最多十個，請先移除一個。'],
  notLookedYet: ['Not looked at yet', '尚未分析'],

  // Chart
  bar_5m: ['5 min', '5 分'],
  bar_1h: ['1 hour', '1 小時'],
  bar_4h: ['4 hours', '4 小時'],
  bar_1d: ['1 day', '1 天'],
  bar_1w: ['1 week', '1 週'],
  chartEach: ['Each bar', '每根'],
  chartLoading: ['Loading the chart…', '正在載入走勢圖…'],
  chartFailed: ['The chart did not load.', '走勢圖沒有載入。'],
  chartLabel: ['Price chart of {name}. Last price {price}.', '{name}的走勢圖，最新價格 {price}。'],
  open: ['Open', '開'],
  high: ['High', '高'],
  low: ['Low', '低'],
  closePrice: ['Close', '收'],

  // Your words to the AI
  tellTitle: ['Tell the AI what you want', '告訴 AI 你的要求'],
  tellText: ['In your own words. The AI reads it at every look.', '用自己的話說，AI 每次分析都會讀到。'],
  tellPlaceholder: ['For example: only trade when you are very sure', '例如：很有把握才交易'],
  tellSend: ['Send', '送出'],
  tellBusy: ['The AI is writing it down… {time}', 'AI 正在整理… {time}'],
  tellFailed: ['The AI did not take it: {why}', 'AI 沒有收到：{why}'],
  tellDone: ['Your instructions are updated', '你的指示已更新'],
  tellNow: ['What the AI follows now', 'AI 目前遵守的指示'],
  tellNone: ['Nothing yet. The AI decides by itself, inside your limits.', '目前沒有。AI 會在你的上限內自行決定。'],
  tellClear: ['Clear', '清除'],
  tellReply: ['The AI’s reply', 'AI 的回覆'],
  tellEx1: ['Only trade when you are very sure', '很有把握才交易'],
  tellEx2: ['Take profit quickly after a fast jump', '急漲之後盡快停利'],
  tellEx3: ['Never bet on a fall', '不要做看跌的交易'],
  tellNeedsAi: ['Connect an AI first.', '請先連接 AI。'],

  // The AI team
  teamTitle: ['Your AI team', '你的 AI 團隊'],
  teamText: ['Each one studies something else. The leader decides.', '每一位分析不同的東西，最後由主管決定。'],
  teamThinking: ['Thinking', '思考中'],
  teamDone: ['Done', '完成'],
  teamWaiting: ['Waiting', '等待中'],
  teamFailed: ['No answer', '沒有回答'],
  memberMore: ['More', '更多'],
  teamModel: ['AI model', 'AI 模型'],
  teamSame: ['Same as the main AI', '與主要 AI 相同'],
  teamLatency: ['Answered in {time}', '{time}內回答'],
  role_fractal_momentum_sentinel: ['Price trend', '價格走勢'],
  roleText_fractal_momentum_sentinel: ['Reads the charts: is the price rising or falling?', '看圖表：價格在漲還是跌？'],
  role_onchain_whisperer: ['Money flow', '資金流向'],
  roleText_onchain_whisperer: ['Watches where the big money goes.', '觀察大筆資金往哪裡走。'],
  role_rbc_sentiment_analyst: ['Odds and mood', '勝算與情緒'],
  roleText_rbc_sentiment_analyst: ['Works out the chance of winning and the mood of the market.', '計算獲利機會，判斷市場情緒。'],
  role_news_reporter: ['News', '新聞'],
  roleText_news_reporter: ['Reads the headlines and asks who gains from them.', '讀新聞，並思考誰從中得利。'],
  role_skeptics: ['Doubter', '質疑者'],
  roleText_skeptics: ['Looks for reasons not to trade, and can stop a trade.', '專找不該交易的理由，可以否決交易。'],
  role_independent_risk_auditor: ['Risk check', '風險檢查'],
  roleText_independent_risk_auditor: ['Suggests the stop-loss, the target and the size.', '建議停損、停利和金額。'],
  role_meta_agent: ['Leader', '決策主管'],
  roleText_meta_agent: ['Hears everyone and makes the decision.', '聽取大家的意見，做出決定。'],

  // Decisions
  decisionTitle: ['What the AI decided', 'AI 的決定'],
  decisionNone: ['No decision yet', '還沒有決定'],
  decisionNoneText: ['After Start, the AI’s decision and its reasons show here.', '開始之後，AI 的決定和理由會顯示在這裡。'],
  decisionFailed: ['No decision in the last look. {why} Open trades keep their stop, and MATS tries again at the next look.', '上一次沒有做出決定。{why}進行中的交易仍有停損，MATS 下次會再試。'],
  fail_signed_out: ['Your AI is no longer signed in.', '你的 AI 已經登出。'],
  fail_quota: ['The quota of your AI account is used up for now.', '你的 AI 帳號目前的額度已經用完。'],
  fail_timeout: ['The AI took too long to answer.', 'AI 太久沒有回答。'],
  fail_offline: ['There was no connection to the AI.', '連不上 AI。'],
  fail_too_long: ['The question was too long for this model.', '問題太長，這個模型無法處理。'],
  fail_model: ['The chosen model is not available.', '選用的模型目前不能使用。'],
  fail_unreadable: ['The answer could not be read.', 'AI 的回答無法讀取。'],
  act_buy: ['Buy: expects a rise', '買進：看漲'],
  act_sell: ['Sell: expects a fall', '賣出：看跌'],
  act_hold: ['Wait: no good chance yet', '觀望：還沒有好機會'],
  act_close: ['Close the trade', '平倉'],
  short_buy: ['Buy', '買進'],
  short_sell: ['Sell', '賣出'],
  short_hold: ['Wait', '觀望'],
  short_close: ['Close', '平倉'],
  sure: ['{n} sure', '把握 {n}'],
  traded: ['The trade was opened', '已經開倉'],
  notTraded: ['No trade was opened: {why}', '沒有開倉：{why}'],
  explain: ['Explain simply', '用白話解釋'],
  explaining: ['Putting it into plain words… {time}', '正在用白話整理… {time}'],
  aiOriginal: ['The AI’s own words', 'AI 的原文'],
  aiReason: ['The AI’s reason', 'AI 的理由'],
  gate_unsure: ['the AI was not sure enough', 'AI 的把握不夠'],
  gate_losses: ['too many recent losses in this market', '這個市場最近虧損太多'],
  gate_toosoon: ['this market was traded too recently', '這個市場剛剛才交易過'],
  gate_direction: ['your settings allow only the other direction', '你的設定只允許另一個方向'],
  gate_yourwords: ['it goes against your instructions', '違反你的指示'],
  gate_trend: ['it goes against the trend', '與趨勢相反'],
  gate_norise: ['the price is not clearly rising', '價格沒有明顯在漲'],
  gate_odds: ['the possible gain does not justify the risk', '可能的獲利不值得冒這個風險'],
  gate_stop: ['no sensible stop-loss was possible', '找不到合理的停損位置'],
  gate_data: ['the price data was missing', '缺少價格資料'],
  gate_order: ['the order did not go through', '下單沒有成功'],
  gate_open: ['this market already has an open trade', '這個市場已經有進行中的交易'],
  gate_own: ['you have a trade of your own in this market', '你自己在這個市場已有倉位'],
  gate_limit: ['your loss limit was reached', '已經達到虧損上限'],
  gate_paused: ['you paused MATS or changed its settings before the order was sent', '下單前你按了暫停或改了設定'],
  gate_nostop: ['Hyperliquid did not take the stop-loss, so MATS stays out of this market for a day', 'Hyperliquid 沒有接受停損，所以 MATS 一天內不碰這個市場'],
  gate_most: ['the most you allow in use at one time is already in use', '同時使用的金額已經到達你設定的上限'],
  gate_money: ['there is not enough free money in the account', '帳戶裡可用的錢不夠'],
  gate_key: ['Hyperliquid no longer accepts the connection; connect your account again', 'Hyperliquid 不再接受這個連接，請重新連接帳戶'],
  gate_keep: ['it is too early to close', '太早平倉'],
  gate_other: ['a safety check said no', '安全檢查沒有通過'],

  // Trades
  tradesTitle: ['Open trades', '進行中的交易'],
  tradesNone: ['No open trades', '目前沒有交易'],
  tradesNoneText: ['When MATS opens one, you follow it here live.', 'MATS 開倉之後，你可以在這裡即時追蹤。'],
  ownTrades: ['Opened by yourself, and left alone by MATS: {list}', '你自己開的倉位，MATS 不會動：{list}'],
  ownHere: ['You have a trade of your own here, so MATS stays out of this market.', '你自己在這個市場有倉位，所以 MATS 不在這裡交易。'],
  sideBuy: ['Expects a rise', '看漲'],
  sideSell: ['Expects a fall', '看跌'],
  opened: ['Opened at', '進場價'],
  now: ['Now', '現價'],
  stop: ['Stop-loss', '停損'],
  target: ['Target', '停利'],
  size: ['Size', '金額'],
  ofDeposit: ['{pct} of the deposit', '保證金的 {pct}'],
  openedAgo: ['Opened {ago}', '{ago}開倉'],
  deposit: ['Deposit', '保證金'],
  noStop: ['No stop-loss is known for this trade.', '查不到這筆交易的停損。'],

  // Hard words, one sentence each
  whatIs: ['What does “{word}” mean?', '「{word}」是什麼意思？'],
  help_stop: ['If the price goes the wrong way and reaches this point, the trade is closed by itself. That keeps the loss small.', '價格走錯方向、碰到這個價位時，會自動平倉，讓虧損不會越來越大。'],
  help_target: ['If the price reaches this point, the trade is closed by itself and the gain is yours.', '價格碰到這個價位時，會自動平倉，把獲利收進口袋。'],
  help_size: ['How big the trade is. When the price moves 1%, you win or lose 1% of this amount.', '這筆交易有多大。價格變動 1%，你就賺或賠這個金額的 1%。'],
  help_deposit: ['The part of your money that is put aside for this trade.', '為了這筆交易，先押著的那部分錢。'],
  help_controlLeverage: [
    'At 3× you put aside one third of the trade. The higher the number, the sooner a wrong trade is closed by force.',
    '3 倍就是只押交易金額的三分之一。數字越大，看錯時越快被強制平倉。',
  ],
  help_sideBuy: ['This trade earns when the price rises and loses when it falls.', '價格上漲就賺，下跌就賠。'],
  help_sideSell: ['This trade earns when the price falls and loses when it rises.', '價格下跌就賺，上漲就賠。'],
  closeTrade: ['Close', '平倉'],
  closeTitle: ['Close {name} now?', '現在平倉{name}？'],
  closeText: ['It closes right away at the market price. The result now is {money}, before the closing fee.', '會立刻以市價平倉。目前損益是 {money}，尚未扣除平倉手續費。'],
  closeDo: ['Close the trade', '確認平倉'],
  closeKeep: ['Keep it', '保留'],
  closed: ['{name} is closed', '{name}已平倉'],
  closeAll: ['Close all', '全部平倉'],
  closeAllTitle: ['Close all {n} trades now?', '現在平倉全部 {n} 筆交易？'],
  whyOpened: ['Why it was opened', '開倉的理由'],

  // Results
  resultsTitle: ['Results', '成績'],
  resultsNone: ['No finished trades yet', '還沒有結束的交易'],
  resultsNoneText: ['After the first one, you see here how much was won or lost, and why.', '第一筆結束之後，這裡會顯示賺賠多少，以及原因。'],
  totalResult: ['Won or lost, after fees', '總損益（已扣手續費）'],
  resultLine: ['The total after each of the {n} trades', '{n} 筆交易後的累計損益'],
  winners: ['Winning trades', '獲利的交易'],
  winnersValue: ['{a} of {b}', '{a} / {b}'],
  avgWin: ['Average win', '平均獲利'],
  avgLoss: ['Average loss', '平均虧損'],
  payoffGood: ['A win brings {x} times what a loss costs.', '一次獲利平均是一次虧損的 {x} 倍。'],
  whyLost: ['Where the losses came from', '虧損從哪裡來'],
  byReason: ['By reason', '依原因'],
  byMarket: ['By market', '依市場'],
  noLoss: ['No losing trade.', '沒有虧損的交易。'],
  tradesN: ['{n} trades', '{n} 筆'],
  tradesOne: ['1 trade', '1 筆'],
  cr_stop: ['Stop-loss reached', '觸及停損'],
  cr_stop_or_target: ['Stop-loss or target reached', '觸及停損或停利'],
  cr_target: ['Target reached', '達到停利'],
  cr_team: ['The AI team chose to close', 'AI 團隊決定平倉'],
  cr_mind: ['The AI team changed its mind', 'AI 團隊改變看法'],
  cr_you: ['You closed it', '你自己平倉'],
  cr_exchange: ['Closed at Hyperliquid', '在 Hyperliquid 平倉'],
  cr_reason: ['The reason for the trade was gone', '開倉的理由不再成立'],
  cr_lock: ['Profit was secured', '鎖定獲利'],
  cr_turn: ['The market turned', '市場反轉'],
  cr_trend: ['The long trend turned', '長期走勢反轉'],
  cr_unknown: ['Reason not recorded', '沒有記錄原因'],

  // History
  historyTitle: ['Past trades', '交易紀錄'],
  openedOn: ['Opened', '開倉'],
  heldFor: ['Held for', '持有時間'],
  entryExit: ['Price in and out', '進出場價格'],
  whyClosed: ['Why it was closed', '平倉的理由'],
  learned: ['What the AI learned', 'AI 學到什麼'],
  deleteTrade: ['Delete from the history', '從紀錄刪除'],
  deleteTitle: ['Delete this trade from the history?', '從紀錄刪除這筆交易？'],
  deleteText: ['The numbers above change too. This cannot be undone.', '上面的成績也會改變，而且無法復原。'],
  deleteDo: ['Delete', '刪除'],
  page: ['Page {a} of {b}', '第 {a} / {b} 頁'],

  // Advanced
  advancedTitle: ['Advanced', '進階'],
  advancedText: ['How MATS learns, its strategy version and its fixed safety rules.', 'MATS 如何學習、策略版本，以及固定的安全規則。'],
  learnTitle: ['What it has learned from', '從哪裡學習'],
  learn_trades: ['Finished trades it remembers', '記得的交易'],
  learn_imagined: ['Imagined trades, made only to learn', '只為學習而做的模擬交易'],
  learn_odds: ['Examples behind its odds of winning', '用來計算勝算的例子'],
  learn_losing: ['Losing patterns it now avoids', '學會避開的虧損模式'],
  learn_groups: ['Groups of similar trades', '相似交易的分組'],
  versionTitle: ['Strategy version', '策略版本'],
  versionNow: ['Version {n}', '第 {n} 版'],
  versionTrades: ['Finished trades with this version: {n}', '這個版本結束的交易：{n} 筆'],
  versionAuto: ['It returns to the previous version by itself when this one does badly over {n} trades.', '如果這個版本在 {n} 筆交易後表現不佳，會自動退回上一版。'],
  versionBack: ['Go back to the previous version', '退回上一版'],
  versionFirst: ['This is the first version. There is nothing to go back to.', '這是第一版，沒有可以退回的版本。'],
  versionBackTitle: ['Go back to the previous version?', '退回上一版？'],
  versionBackText: ['New decisions then use the earlier settings. Open trades are not touched.', '之後的決定會使用較早的設定，不影響進行中的交易。'],
  versionBackDone: ['The previous version is in use', '已改用上一版'],
  rulesTitle: ['Safety rules that are always on', '永遠開啟的安全規則'],
  rule1: ['Each trade has its own deposit. A loss cannot reach the rest of your account.', '每筆交易的保證金各自獨立，虧損不會動到帳戶其他資金。'],
  rule2: ['An order that got no answer is never sent twice.', '沒有收到回覆的訂單，不會重複送出。'],
  rule3: ['The AI cannot change its own safety rules.', 'AI 不能更改自己的安全規則。'],
  rule4: [
    'Nothing new is opened after a loss of {a} in one day. After a fall of {b} from the best moment, MATS pauses itself.',
    '一天虧損 {a} 就不再開新交易；從最高點下跌 {b}，MATS 會自動暫停。',
  ],

  // Connecting an AI
  aiTitle: ['Connect an AI', '連接 AI'],
  aiText: ['Use one you already have. You can change it whenever you like.', '用你已經有的就可以，隨時可以更換。'],
  aiKeys: ['Use an API key', '使用 API 金鑰'],
  aiKeysText: ['For developers. Each question is billed to your key.', '適合開發者，每次提問都會向你的金鑰收費。'],
  ai_antigravity: ['Google AI', 'Google AI'],
  aiSub_antigravity: ['With your Google account (Antigravity)', '使用 Google 帳號（Antigravity）'],
  ai_codex: ['ChatGPT', 'ChatGPT'],
  aiSub_codex: ['With your ChatGPT account (Codex)', '使用 ChatGPT 帳號（Codex）'],
  'ai_claude-code': ['Claude', 'Claude'],
  'aiSub_claude-code': ['With your Claude account (Claude Code)', '使用 Claude 帳號（Claude Code）'],
  ai_ollama: ['Ollama', 'Ollama'],
  aiSub_ollama: ['On this computer or in Ollama’s cloud', '在這台電腦上，或 Ollama 雲端'],
  ai_openai: ['OpenAI API', 'OpenAI API'],
  aiSub_openai: ['Key from platform.openai.com', '金鑰來自 platform.openai.com'],
  ai_anthropic: ['Claude API', 'Claude API'],
  aiSub_anthropic: ['Key from platform.claude.com', '金鑰來自 platform.claude.com'],
  ai_gemini: ['Gemini API', 'Gemini API'],
  aiSub_gemini: ['Key from aistudio.google.com', '金鑰來自 aistudio.google.com'],
  state_ready: ['Connected', '已連接'],
  state_checking: ['Checking…', '檢查中…'],
  state_signed_out: ['Not signed in', '未登入'],
  state_not_installed: ['Not installed', '尚未安裝'],
  state_no_key: ['No key yet', '尚未輸入金鑰'],
  state_key_rejected: ['The key was refused', '金鑰被拒絕'],
  state_no_model: ['This model is not available', '無法使用這個模型'],
  state_offline: ['Not running', '沒有在執行'],
  state_unknown: ['No answer to the check', '檢查沒有得到回應'],
  inUse: ['In use', '使用中'],
  useThis: ['Use this', '使用這個'],
  signIn: ['Sign in', '登入'],
  install: ['How to install', '如何安裝'],
  checkAgain: ['Check again', '再檢查一次'],
  test: ['Test', '測試'],
  testing: ['Asking it a question… {time}', '正在問它一個問題… {time}'],
  testOk: ['It works. It answered in {time}.', '可以使用，{time}內就回答了。'],
  testBad: ['It did not answer: {why}', '它沒有回答：{why}'],
  model: ['Model', '模型'],
  modelNote: ['Strong models think better but slower.', '較強的模型想得更好，但比較慢。'],
  modelFast: ['fast', '快速'],
  modelStrong: ['strong', '較強'],
  loginOpened: ['A sign-in page opens in your browser. Finish there and this window notices by itself.', '瀏覽器會開啟登入頁面，完成後這裡會自動更新。'],
  loginLink: ['No page? Open it here', '沒有看到頁面？按這裡開啟'],
  loginWaiting: ['Waiting for you… {time}', '等待你登入… {time}'],
  loginCode: ['If the page shows a code, paste it here', '如果頁面顯示代碼，請貼在這裡'],
  loginDone: ['{name} is connected', '{name}已連接'],
  loginFailed: ['The sign-in did not finish.', '登入沒有完成。'],
  loginTimeout: ['The sign-in took longer than five minutes and was stopped. Close the page in your browser and sign in again.', '登入超過五分鐘，已經停止。請關閉瀏覽器的登入頁面，再登入一次。'],
  loginCancelled: ['Cancelled. You can close the sign-in page in your browser.', '已取消。你可以關閉瀏覽器的登入頁面。'],
  installFirst: ['Install it first, then come back and press “Check again”.', '請先安裝，再回到這裡按「再檢查一次」。'],
  installDo: ['Install and sign in', '安裝並登入'],
  installText: ['MATS installs the official program on this computer, then opens the sign-in page.', 'MATS 會在這台電腦安裝官方程式，再開啟登入頁面。'],
  installing: ['Installing… {time}', '正在安裝… {time}'],
  installingText: ['This takes a minute or two. The sign-in page then opens by itself.', '大約需要一兩分鐘，完成後會自動開啟登入頁面。'],
  installFailed: ['The installation did not finish. Try again, or install it by hand.', '安裝沒有完成。請再試一次，或自己安裝。'],
  offlineOllama: ['Open the Ollama app, then press “Check again”.', '請開啟 Ollama，再按「再檢查一次」。'],
  keyLabel: ['API key', 'API 金鑰'],
  keyCheck: ['Check and save', '檢查並儲存'],
  keyChecking: ['Checking the key…', '正在檢查金鑰…'],
  keyRemove: ['Remove the key', '移除金鑰'],
  keyRemoved: ['The key of {name} is removed', '已移除 {name} 的金鑰'],
  keyUnchecked: ['Saved, but {name} did not answer the check yet.', '已儲存，但 {name} 還沒有回應檢查。'],
  keyGet: ['Where do I get a key?', '哪裡可以取得金鑰？'],
  keyRejected: ['The provider refused this key. It was not saved.', '供應商拒絕了這組金鑰，沒有儲存。'],
  keyPrivate: ['The key stays on this computer.', '金鑰只會留在這台電腦。'],
  enterKey: ['Enter key', '輸入金鑰'],

  // Real account
  realTitle: ['Connect your Hyperliquid account', '連接你的 Hyperliquid 帳戶'],
  realIntro: [
    'Hyperliquid is the exchange where your money stays. MATS gets permission to trade there. It can never withdraw your money.',
    'Hyperliquid 是交易所，你的錢一直放在那裡。MATS 只得到交易的許可，永遠不能提領你的錢。',
  ],
  walletPick: ['Choose the wallet you use on Hyperliquid', '選擇你在 Hyperliquid 使用的錢包'],
  walletPickText: ['You confirm twice in the wallet. Nothing to copy, no cost.', '在錢包確認兩次就完成，不用複製任何東西，也不用付費。'],
  walletOpen: ['Confirm in {name} that this page may see your address.', '請在 {name} 同意本頁讀取你的地址。'],
  walletSign: ['Now sign in {name}. This lets MATS trade, but not withdraw.', '接著在 {name} 簽名。這會允許 MATS 交易，但不能提領。'],
  walletSend: ['Handing your permission to Hyperliquid…', '正在把你的許可交給 Hyperliquid…'],
  walletName: ['Browser wallet', '瀏覽器錢包'],
  walletCancelled: ['You said no in the wallet. Nothing was changed.', '你在錢包按了拒絕，沒有任何變動。'],
  walletPending: ['{name} is already waiting for your answer. Open it there.', '{name} 正在等你回覆，請到錢包裡查看。'],
  walletNoMoney: ['This account is not on Hyperliquid yet. Put money in first (below), then choose the wallet again.', 'Hyperliquid 還沒有這個帳戶。請先存入資金（見下方），再選一次錢包。'],
  walletOdd: ['MATS cannot use the signature of this wallet. Connect with a key instead (below).', 'MATS 無法使用這個錢包的簽名，請改用鑰匙連接（見下方）。'],
  walletLate: ['The permission had to be signed within ten minutes. Choose the wallet again.', '超過十分鐘沒有簽名，請再選一次錢包。'],
  walletRefused: ['Hyperliquid did not accept it: {why}', 'Hyperliquid 沒有接受：{why}'],
  walletOther: ['The wallet signed with another account than the one it showed. Nothing was saved. Pick one account in {name} and try again.', '錢包簽名用的帳戶和它顯示的不同，沒有儲存任何資料。請在 {name} 選定一個帳戶，再試一次。'],
  walletNone: ['There is no wallet in this browser', '這個瀏覽器沒有錢包'],
  walletNoneText: ['Open this page in the browser that has your wallet, for example MetaMask or Rabby.', '請用裝有錢包（例如 MetaMask 或 Rabby）的瀏覽器開啟本頁。'],
  newHere: ['No money on Hyperliquid yet?', '還沒有在 Hyperliquid 存入資金？'],
  newHere1: ['Open Hyperliquid and connect your wallet there.', '開啟 Hyperliquid，在那裡連接你的錢包。'],
  newHere2: ['Press “Deposit” and send USDC. Send at least 10: smaller orders are refused, and a deposit below 5 is lost.', '按「Deposit」存入 USDC。至少存 10：太小的訂單會被拒絕，而少於 5 的存款會遺失。'],
  newHere3: ['Come back here and choose your wallet.', '回到這裡，選擇你的錢包。'],
  byKey: ['Signed up on Hyperliquid by e-mail? Connect with a key', '用電子郵件註冊 Hyperliquid？改用鑰匙連接'],
  accountUntil: ['Your permission lasts until {date}. After that, connect again.', '你的許可到 {date}為止，之後請再連接一次。'],
  accountRefused: ['Hyperliquid no longer accepts this connection. MATS cannot trade until you connect again.', 'Hyperliquid 已不接受這個連接。重新連接之前，MATS 無法交易。'],
  accountChecking: ['Asking Hyperliquid whether it accepts this connection…', '正在向 Hyperliquid 確認這個連接…'],
  accountSilent: ['Hyperliquid does not answer at the moment. MATS keeps asking.', 'Hyperliquid 目前沒有回應，MATS 會繼續詢問。'],
  accountAgain: ['Connect again', '重新連接'],
  accountLostTitle: ['MATS cannot reach your Hyperliquid account', 'MATS 無法使用你的 Hyperliquid 帳戶'],
  accountRenewed: ['The connection works again', '已重新連接'],
  realStep2: ['Make an API wallet there and copy its private key', '在那裡建立 API 錢包，複製它的私鑰'],
  realStep2Text: ['This key can trade, but it cannot withdraw your money.', '這把鑰匙只能交易，不能提領你的資金。'],
  realStep3: ['Paste the key here', '把私鑰貼在這裡'],
  realOpen: ['Open Hyperliquid', '開啟 Hyperliquid'],
  realOpenApi: ['Open the API wallet page', '開啟 API 錢包頁面'],
  realKey: ['Private key of the API wallet', 'API 錢包的私鑰'],
  realConnect: ['Connect', '連接'],
  realConnecting: ['Asking Hyperliquid whose key this is…', '正在向 Hyperliquid 查詢這把鑰匙…'],
  realNotKey: ['This is not a private key. It starts with 0x and has 64 characters after that.', '這不是私鑰。私鑰以 0x 開頭，後面有 64 個字元。'],
  realUnknown: ['Hyperliquid does not know this key. Make the API wallet first, and press “Authorize” there.', 'Hyperliquid 不認識這把鑰匙。請先建立 API 錢包，並在那裡按下「Authorize」。'],
  realUnreachable: ['Hyperliquid did not answer. Nothing was saved. Try again in a moment.', 'Hyperliquid 沒有回應，沒有儲存任何資料，請稍後再試。'],
  realConnected: ['Your account', '你的帳戶'],
  realConnectedNow: ['Your account is connected. MATS still trades with practice money.', '帳戶已連接，MATS 仍在使用練習金。'],
  realMainKey: ['This is the key of the wallet itself. Whoever gets it can take the money. An API wallet is safer.', '這是錢包本身的私鑰，拿到的人可以領走資金。改用 API 錢包比較安全。'],
  realRemove: ['Disconnect the account', '中斷帳戶連接'],
  realRemoved: ['The account is disconnected', '帳戶已中斷連接'],
  realConfirmTitle: ['Switch to real money?', '改用真錢？'],
  proofTitle: ['What your practice shows', '你的練習成績'],
  proofNone: ['No practice trade has finished yet, so nobody can say whether this earns money.', '還沒有任何練習交易結束，沒有人能說這樣會不會賺錢。'],
  proofFew: ['{n} finished, {money} after fees. It takes at least {need} to tell luck from skill.', '已結束 {n} 筆，扣手續費後 {money}。至少要 {need} 筆，才分得出運氣和實力。'],
  proofLoss: ['{n} finished, {money} after fees. So far this loses money.', '已結束 {n} 筆，扣手續費後 {money}。到目前為止是虧錢的。'],
  proofGain: ['{n} finished, {money} after fees. A good sign, but no promise.', '已結束 {n} 筆，扣手續費後 {money}。這是好現象，但不保證未來。'],
  proofTick: ['I know that I can lose this money.', '我知道我可能會虧掉這些錢。'],
  realConfirm1: ['MATS then opens and closes real trades by itself, day and night.', 'MATS 會日夜自行開倉和平倉，用的是真錢。'],
  realConfirm2: ['Each trade is about {size}, with a deposit of about {deposit}.', '每筆約 {size}，保證金約 {deposit}。'],
  realConfirmOwn: ['Trades you opened yourself are left alone. MATS stays out of those markets.', '你自己開的倉位不會被動用，MATS 也不會在那些市場交易。'],
  realConfirmClose: ['Your {n} practice trades are closed first.', '會先平倉你的 {n} 筆練習交易。'],
  realConfirmDo: ['Use real money', '使用真錢'],
  realStay: ['Stay with practice', '繼續練習'],
  practiceConfirmTitle: ['Go back to practice?', '改回練習？'],
  practiceConfirmClose: ['Your {n} real trades are closed first, at the market price.', '會先以市價平倉你的 {n} 筆真實交易。'],
  practiceConfirmText: ['After that, no real money is used.', '之後不會再動用真錢。'],
  practiceConfirmDo: ['Back to practice', '改回練習'],
  switchedReal: ['Real money is in use', '已改用真錢'],
  switchedPractice: ['Practice money is in use', '已改用練習金'],
  realBadge: ['Real money', '真錢交易中'],
  removeFirst: ['Go back to practice first.', '請先改回練習。'],

  // Settings
  setAi: ['Artificial intelligence', '人工智慧'],
  setAccount: ['Real account', '真實帳戶'],
  setAccountNone: ['Not connected. You trade with practice money.', '尚未連接，目前使用練習金。'],
  setAccountSilent: ['Hyperliquid does not answer at the moment.', 'Hyperliquid 目前沒有回應。'],
  setAccountRefused: ['Hyperliquid no longer accepts it. Connect again.', 'Hyperliquid 已不接受，請重新連接。'],
  setConnect: ['Connect', '連接'],
  manage: ['Manage', '管理'],
  setTelegram: ['Messages on Telegram', 'Telegram 通知'],
  setTelegramText: ['Get a message when the AI opens or closes a trade.', 'AI 開倉或平倉時，收到通知。'],
  tgToken: ['Bot token from @BotFather', '@BotFather 提供的 Bot token'],
  tgFind: ['Find my chat', '尋找我的聊天室'],
  tgFindText: ['Send your bot any message first, then press the button.', '先傳任何訊息給你的 bot，再按這個按鈕。'],
  tgFound: ['The chat is connected', '聊天室已連接'],
  tgNotFound: ['No chat found. Send your bot a message and try again.', '找不到聊天室。請先傳訊息給你的 bot，再試一次。'],
  tgOpen: ['When a trade opens', '開倉時通知'],
  tgClose: ['When a trade closes', '平倉時通知'],
  tgProfit: ['Only when it closes with a profit', '只在獲利平倉時通知'],
  setMore: ['More', '更多'],
  setMassive: ['Massive key: option data for shares and indices', 'Massive 金鑰：股票和指數的選擇權資料'],
  setMassiveNote: ['Works after MATS is started again.', '重新啟動 MATS 後生效。'],
  setSupabaseUrl: ['Supabase address: keep a copy of every analysis', 'Supabase 網址：保存每次分析的副本'],
  setSupabaseKey: ['Supabase service key', 'Supabase 服務金鑰'],
  setToken: ['MATS access token', 'MATS 存取權杖'],
  setTokenText: ['Only needed when MATS runs on another computer with a token.', '只有當 MATS 在其他電腦上並設有權杖時才需要。'],
  optional: ['Optional', '選填'],
  setForget: ['Start over', '重新開始'],
  setForgetText: ['Deletes the trade history and what the AI learned from it.', '刪除交易紀錄，以及 AI 從中學到的內容。'],
  setForgetButton: ['Delete everything', '全部刪除'],
  setForgetType: ['Type RESET to confirm. This cannot be undone.', '輸入 RESET 確認，此動作無法復原。'],
  forgetDone: ['Everything was deleted', '已全部刪除'],
  tokenTitle: ['MATS asks for its access token', 'MATS 需要存取權杖'],
  tokenText: ['It is the value of MATS_API_TOKEN on the computer that runs MATS. It is forgotten when you close this tab.', '也就是執行 MATS 的電腦上 MATS_API_TOKEN 的值。關閉分頁後就會忘記。'],

  // Turning off
  offTitle: ['Turn MATS off?', '要關閉 MATS 嗎？'],
  offText: ['MATS stops trading. To start it again, {how}.', 'MATS 會停止交易。要再次啟動，請{how}。'],
  offPractice: ['Your {n} practice trades are not watched while it is off.', '關閉期間，不會有人看管你的 {n} 筆練習交易。'],
  offReal: ['Your {n} real trades stay open at Hyperliquid. Nobody but Hyperliquid watches them then.', '你的 {n} 筆真實交易會留在 Hyperliquid，之後只剩 Hyperliquid 看管。'],
  offDo: ['Turn off', '關閉'],
  offKeep: ['Keep it on', '繼續執行'],
  offDone: ['MATS is off', 'MATS 已關閉'],

  // Errors
  err_ai_failed: ['The AI did not answer. Try again.', 'AI 沒有回答，請再試一次。'],
  err_offline: ['MATS did not answer. Is it still running?', 'MATS 沒有回應，請確認它還在執行。'],
  err_token: ['MATS asks for its access token.', 'MATS 需要存取權杖。'],
  err_needs_account: ['Connect your Hyperliquid account first.', '請先連接你的 Hyperliquid 帳戶。'],
  err_paused: ['MATS is paused.', 'MATS 已暫停。'],
  err_busy: ['The AI is already looking.', 'AI 正在分析了。'],
  err_not_ready: ['MATS is still starting. Try again in a moment.', 'MATS 還在啟動，請稍後再試。'],
  err_shutting_down: ['MATS is being turned off.', 'MATS 正在關閉。'],
  err_real_mode: ['Go back to practice first.', '請先改回練習。'],
  err_open_trades: ['Close the open trades first.', '請先平倉進行中的交易。'],
  err_not_closed: ['Not everything was closed. What is still in the list is open and keeps its stop-loss. Try again.', '沒有全部平倉成功。還在清單裡的交易仍在進行，停損也還在。請再試一次。'],
  err_bad_value: ['This value cannot be saved.', '這個值無法儲存。'],
  footer: ['MATS makes no promise of profit. Trading can lose money.', 'MATS 不保證獲利，交易可能造成虧損。'],
} as const satisfies Record<string, readonly [string, string]>;

export type TextKey = keyof typeof TEXT;
type Vars = Record<string, string | number>;

export const hasText = (key: string): key is TextKey => key in TEXT;

export interface I18n {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: TextKey, vars?: Vars) => string;
  /** "5 min ago" */
  ago: (at: number, now: number) => string;
  /** "1 min 20 s" */
  span: (ms: number) => string;
  /** Several parts in one sentence. */
  list: (parts: readonly string[]) => string;
  /** The sentence for a refused request. */
  why: (err: unknown) => string;
}

/** Chinese is set with a space beside Latin letters and numbers: 「每 5 分鐘」. */
function spaced(text: string): string {
  return text.replace(/([\u4e00-\u9fff])([A-Za-z0-9$+−])/g, '$1 $2').replace(/([A-Za-z0-9%])([\u4e00-\u9fff])/g, '$1 $2');
}

const LANG_KEY = 'mats.lang';

function firstLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // No storage: follow the browser.
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

const Context = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(firstLang);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-Hant-TW' : 'en';
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // The choice then lasts until the page closes.
    }
  }, [lang]);

  const value = useMemo<I18n>(() => {
    const column = lang === 'zh' ? 1 : 0;
    const t: I18n['t'] = (key, vars) => {
      const text = TEXT[key][column].replace(/\{(\w+)\}/g, (whole, name: string) => String(vars?.[name] ?? whole));
      return lang === 'zh' ? spaced(text) : text;
    };
    // A number never stands at the end of a line without its unit.
    const unit = (n: number, en: string, zh: string) => `${n}\u00a0${lang === 'zh' ? zh : en}`;

    return {
      lang,
      setLang,
      t,
      ago: (at, now) => {
        const seconds = Math.max(0, Math.round((now - at) / 1000));
        if (seconds < 10) return lang === 'zh' ? '剛剛' : 'just now';
        const part =
          seconds < 60
            ? unit(seconds, 's', '秒')
            : seconds < 3_600
              ? unit(Math.floor(seconds / 60), 'min', '分鐘')
              : seconds < 86_400
                ? unit(Math.floor(seconds / 3_600), 'h', '小時')
                : unit(Math.floor(seconds / 86_400), seconds < 172_800 ? 'day' : 'days', '天');
        return lang === 'zh' ? `${part}前` : `${part} ago`;
      },
      span: (ms) => {
        const seconds = Math.max(0, Math.round(ms / 1000));
        const parts: string[] = [];
        const days = Math.floor(seconds / 86_400);
        const hours = Math.floor((seconds % 86_400) / 3_600);
        const minutes = Math.floor((seconds % 3_600) / 60);
        if (days) parts.push(unit(days, days === 1 ? 'day' : 'days', '天'));
        if (hours) parts.push(unit(hours, 'h', '小時'));
        if (minutes && !days) parts.push(unit(minutes, 'min', '分'));
        if (!days && !hours && (seconds % 60 || !minutes)) parts.push(unit(seconds % 60, 's', '秒'));
        return parts.join(' ');
      },
      list: (parts) => parts.join(lang === 'zh' ? '，' : ', '),
      why: (err) => {
        const code = err !== null && typeof err === 'object' && 'code' in err ? `err_${String(err.code)}` : '';
        if (hasText(code)) return t(code);
        return err instanceof Error ? err.message : String(err);
      },
    };
  }, [lang]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('I18nProvider is missing');
  return value;
}
