// All words on the screen, in English and Traditional Chinese (Taiwan).
// Plain words only: someone who never traded must understand every line.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Lang } from '../../src/shared/names.ts';

export type { Lang };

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
  done: ['Done', '完成'],
  save: ['Save', '儲存'],
  saved: ['Saved', '已儲存'],
  retry: ['Try again', '再試一次'],
  next: ['Next', '下一頁'],
  previous: ['Previous', '上一頁'],

  // Tabs on a phone
  tabTrade: ['Trade', '交易'],
  tabAi: ['AI', 'AI'],
  tabResults: ['Results', '成績'],

  // What MATS is doing now
  loadingTitle: ['Connecting to MATS…', '正在連接 MATS…'],
  offlineTitle: ['MATS is not running', 'MATS 沒有在執行'],
  offlineText: ['To start it, {how}. This page then connects by itself.', '要啟動它，請{how}。本頁會自動連上。'],
  startByFile: ['open the MATS folder and double-click “{file}”', '開啟 MATS 資料夾，按兩下「{file}」'],
  startByCommand: ['run “npm start” in the MATS folder', '在 MATS 資料夾執行「npm start」'],
  setupTitle: ['Let MATS trade for you', '讓 MATS 替你交易'],
  setupText: [
    'Connect an AI, choose the markets, press Start. Your AI team then watches them day and night and trades when it sees a good chance.',
    '連接 AI、選擇市場、按下開始。AI 團隊會日夜替你看市場，看到好機會就交易。',
  ],
  stepAi: ['Connect an AI', '連接 AI'],
  noAi: ['No AI connected', '尚未連接 AI'],
  stepAiText: ['It makes the decisions. Your Google, ChatGPT or Claude sign-in is enough.', '由它做決定。用 Google、ChatGPT 或 Claude 帳號登入就可以。'],
  stepAiDone: ['{name} is connected', '已連接{name}'],
  stepAiChecking: ['Checking which AI you have…', '正在檢查你有哪些 AI…'],
  stepMarket: ['Choose the markets', '選擇市場'],
  stepMarketText: ['Tap as many as you like, up to ten.', '點一下就選，最多十個。'],
  stepMarketMore: ['{n} chosen, up to ten. The more you choose, the more chances MATS finds.', '已選 {n} 個，最多十個。選越多，機會越多。'],
  stepMarketDone: ['Ten chosen.', '已選滿十個。'],
  moreMarkets: ['More markets', '更多市場'],
  stepStart: ['Start', '開始'],
  stepStartPractice: ['You begin with {money} of practice money. No real money is used.', '一開始使用 {money} 練習金，不會動用真錢。'],
  stepStartReal: ['MATS trades with the real money in your Hyperliquid account.', 'MATS 會使用你 Hyperliquid 帳戶裡的真錢。'],
  needsAi: ['Connect an AI first.', '請先連接 AI。'],
  needsMarket: ['Choose a market first.', '請先選擇市場。'],
  change: ['Change', '更換'],
  thinkingTitle: ['The AI team is studying {markets}', 'AI 團隊正在分析{markets}'],
  thinkingTime: ['{time} so far', '已用 {time}'],
  thinkingLast: ['the last look took {time}', '上一次用了 {time}'],
  phase1: ['Study', '分析'],
  phase2: ['Decide', '決定'],
  phase3: ['Question', '質疑'],
  phase4: ['Order', '下單'],
  waitingTitle: ['Next look in {time}', '{time}後再看市場'],
  waitingSoon: ['The next look starts now', '即將開始下一次分析'],
  waitingText: ['MATS is running. The team last looked {ago}, with {n} questions to your AI.', 'MATS 執行中。團隊在{ago}看過市場，問了 AI {n} 個問題。'],
  waitingQuiet: ['MATS is running. It measured the markets {ago}. Nothing had happened, so your AI was not asked.', 'MATS 執行中。{ago}量測過市場，沒有新變化，所以沒有動用你的 AI。'],
  waitingClosed: ['MATS is running. It measured the markets {ago}. None of them is worth a new trade right now, so your AI was not asked.', 'MATS 執行中。{ago}量測過市場，目前沒有一個適合開倉，所以沒有動用你的 AI。'],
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
  limitDaily: [
    'The last day cost {pct} of the account, which is the limit. MATS opens nothing new until that has passed.',
    '過去一天虧損達到上限（帳戶的 {pct}），MATS 先不開新交易，過了之後會自動繼續。',
  ],
  limitUnknown: [
    'Hyperliquid did not tell what the last day won or lost, so MATS opens nothing new for now.',
    '暫時查不到過去一天的損益，所以 MATS 先不開新交易。',
  ],
  examFirst: [
    'Real money waits: the {who} first has to pass its exam with this AI. That takes a few minutes.',
    '真錢先等一下：{who}要先用這個 AI 通過考試，大約需要幾分鐘。',
  ],
  limitFallTitle: ['MATS has paused itself', 'MATS 已自動暫停'],
  limitFallText: ['The account fell {pct} from its best moment. Think it over before you press Start.', '帳戶從最高點下跌了 {pct}。想清楚再按「開始」。'],

  // How careful
  risk: ['How careful?', '要多小心？'],
  risk_calm: ['Careful', '穩健'],
  risk_balanced: ['Balanced', '平衡'],
  risk_bold: ['Bold', '積極'],
  riskLoss: ['A wrong trade costs about {money} at most.', '看錯一次，最多約虧 {money}。'],
  riskOwn: ['You have set your own amounts.', '目前使用你自訂的金額。'],
  riskSelf: ['Set it yourself', '自己調整'],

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
  controlPeriodHelp: ['Every look measures all your markets. Your AI is asked only when something has happened, 7 questions at most.', '每次都會量測所有市場；有變化時才問 AI，最多 7 個問題。'],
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
  tooDear: ['Fees too high: hardly ever a trade', '手續費太高，幾乎不會開倉'],
  marketsFew: ['With one market, MATS opens about two trades a week. With ten, it is one or two a day.', '只選一個市場，MATS 大約一星期開兩筆交易；選滿十個，大約每天一兩筆。'],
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
  feesHigh: ['High fees: {money} per $100', '手續費偏高：每 $100 {money}'],
  marketsFull: ['Ten is the most. Remove one first.', '最多十個，請先移除一個。'],
  notLookedYet: ['Not looked at yet', '尚未分析'],

  // Chart
  bar_5m: ['5 min', '5 分'],
  bar_1h: ['1 hour', '1 小時'],
  bar_4h: ['4 hours', '4 小時'],
  bar_1d: ['1 day', '1 天'],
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
  tellText: ['In your own words. The Assistant turns them into rules.', '用自己的話說，助理會把它變成規則。'],
  tellPlaceholder: ['For example: no new trades at the weekend', '例如：週末不要開新交易'],
  tellSend: ['Send', '送出'],
  tellBusy: ['The AI is writing it down… {time}', 'AI 正在整理… {time}'],
  tellFailed: ['The AI did not take it: {why}', 'AI 沒有收到：{why}'],
  tellNow: ['Your rules', '你的規則'],
  tellNone: ['None yet. The team decides by itself, inside your limits.', '目前沒有。團隊會在你的上限內自行決定。'],
  ruleEnforced: ['MATS itself sees to it: no agent can break it.', '由 MATS 強制執行，任何成員都不能違反。'],
  ruleWeighed: ['The team reads it before every decision.', '團隊每次決定前都會讀到。'],
  ruleRemove: ['Remove the rule “{rule}”', '移除規則「{rule}」'],
  tellReply: ['The Assistant’s reply', '助理的回覆'],
  tellEx1: ['No new trades at night', '晚上不要開新交易'],
  tellEx2: ['Never bet on a fall', '不要做看跌的交易'],
  tellEx3: ['Be careful before big news', '重大新聞前要小心'],

  // The AI team
  teamTitle: ['Your AI team', '你的 AI 團隊'],
  teamText: ['Nine agents, nine different jobs. Each one is measured, and whoever is right more often is heard more.', '九位成員，九種不同的工作。每一位都有成績，越常看對，說話越有份量。'],
  teamThinking: ['Thinking', '思考中'],
  teamLearning: ['In training', '自我訓練中'],
  teamDone: ['Done', '完成'],
  teamWaiting: ['Waiting', '等待中'],
  teamFailed: ['No answer', '沒有回答'],
  teamResting: ['Not counted now', '暫不採計'],
  memberMore: ['More', '更多'],
  teamModel: ['AI model', 'AI 模型'],
  teamSame: ['Same as the main AI', '與主要 AI 相同'],
  teamLatency: ['Answered in {time}', '{time}內回答'],
  role_market_agent: ['Market watch', '市場監測'],
  roleText_market_agent: ['Measures every market, guards the stops, does the arithmetic.', '量測每個市場、看管停損、負責所有計算。'],
  role_fractal_momentum_sentinel: ['Price trend', '價格走勢'],
  roleText_fractal_momentum_sentinel: ['Reads the chart: where is the price going?', '看圖表：價格往哪裡走？'],
  role_onchain_whisperer: ['Money flow', '資金流向'],
  roleText_onchain_whisperer: ['Sees who is coming, who is leaving and who pays for it.', '看誰進場、誰離場，以及誰在付錢。'],
  role_rbc_sentiment_analyst: ['Odds and mood', '勝算與情緒'],
  roleText_rbc_sentiment_analyst: ['Counts what followed hours like this one.', '統計過去相似時刻之後發生了什麼。'],
  role_news_reporter: ['News', '新聞'],
  roleText_news_reporter: ['Asks whether a headline is an event, and already in the price.', '判斷新聞是不是大事，價格是否已經反映。'],
  role_independent_risk_auditor: ['Risk check', '風險檢查'],
  roleText_independent_risk_auditor: ['Checks whether the reason of every open trade still holds.', '檢查每筆交易的理由是否還成立。'],
  role_meta_agent: ['Leader', '決策主管'],
  roleText_meta_agent: ['Reads every word of the others and decides.', '讀完每個人的意見，做出決定。'],
  role_skeptics: ['Doubter', '質疑者'],
  roleText_skeptics: ['Looks for the strongest reason against a trade, and can stop it.', '找出最有力的反對理由，可以否決交易。'],
  role_terminal_agent: ['Assistant', '助理'],
  roleText_terminal_agent: ['Turns your words into rules and reviews every closed trade.', '把你的話變成規則，檢討每筆結束的交易。'],
  say_up: ['expects a rise', '看漲'],
  say_down: ['expects a fall', '看跌'],
  say_none: ['sees no reason', '沒有看法'],
  say_keep: ['keep it', '續抱'],
  say_pass: ['let it pass', '放行'],
  say_refuse: ['said no', '否決'],
  is_rising: ['Rising', '上升'],
  is_falling: ['Falling', '下跌'],
  is_sideways: ['Sideways', '橫盤'],
  is_stormy: ['Stormy', '劇烈震盪'],
  is_unknown: ['Too little data', '資料不足'],
  forHours: ['for {n} h', '已 {n} 小時'],
  longWay: ['30 days {month} · 90 days {quarter}', '30 天 {month} · 90 天 {quarter}'],
  watchFree: ['Works without AI, so it costs no quota.', '不使用 AI，所以不花額度。'],
  reviewed: ['reviewed', '檢討'],
  reviewNone: ['Reviews a trade as soon as it is closed.', '交易一結束就會檢討。'],
  exam: ['Exam', '考試'],
  rightCalls: ['Was right', '看對次數'],
  voice: ['Weight', '份量'],
  notesTitle: ['Notes it wrote for itself', '它寫給自己的筆記'],
  notesNone: ['None needed so far.', '目前不需要。'],
  notesVersion: ['Version {n}', '第 {n} 版'],
  notesBack: ['Back to version {n}', '退回第 {n} 版'],
  examTaken: ['exam {ago}', '{ago}考試'],
  examNow: ['Take the exam now', '現在考試'],
  accuracyNow: ['{pct} of its answers without an error', '{pct} 的回答沒有錯誤'],
  atOnce: ['{n} markets per question', '每題 {n} 個市場'],
  restingVoice: ['It was wrong too often lately. It keeps answering, but is not counted until that is better.', '它最近太常看錯。它會繼續回答，但好轉之前不列入計算。'],
  restingLeader: ['It was wrong too often lately. Nothing new is opened until that is better.', '它最近太常看錯。好轉之前不開新交易。'],
  restingDoubter: ['It stopped too many good trades. Until that is better, it only advises.', '它擋下太多好交易。好轉之前只提供建議。'],

  // Decisions
  decisionTitle: ['What the team decided', '團隊的決定'],
  decisionNone: ['No decision yet', '還沒有決定'],
  decisionNoneText: ['After Start, every decision and its reason show here.', '開始之後，每個決定和理由會顯示在這裡。'],
  decisionFailed: ['A question got no answer in the last look. {why} Open trades keep their stop, and MATS tries again at the next look.', '上一次有問題沒有得到回答。{why}進行中的交易仍有停損，MATS 下次會再試。'],
  notDecided: ['Not decided yet. The team looks at it again soon.', '還沒有決定，團隊很快會再看一次。'],
  nobodyAsked: ['Nothing needs a decision right now, so your AI was not asked. That saves your quota.', '目前沒有需要決定的事，所以沒有問 AI，替你省下額度。'],
  clear_no_reason: ['No agent sees a good enough reason for a trade now.', '目前沒有成員看到足夠的交易理由。'],
  marketsWaiting: ['{n} markets', '{n} 個市場'],
  andList: [', ', '、'],
  clear_stands: ['The reason for the trade still stands.', '這筆交易的理由仍然成立。'],
  quiet_middle: ['Sideways, in the middle of the day’s range.', '橫盤，價格在當天區間的中間。'],
  quiet_usual: ['Hardly anybody came or left here.', '這裡進出的人和平常差不多。'],
  quiet_chance: ['What followed hours like this one was only chance.', '過去相似的時刻看不出規律。'],
  quiet_no_news: ['No fresh headline.', '沒有新消息。'],
  fail_signed_out: ['Your AI is no longer signed in.', '你的 AI 已經登出。'],
  fail_versions: ['This AI program and MATS do not fit together. Update both.', '這個 AI 程式和 MATS 的版本不合，請把兩者都更新。'],
  fail_quota: ['The quota of your AI account is used up for now.', '你的 AI 帳號目前的額度已經用完。'],
  fail_timeout: ['The AI took too long to answer.', 'AI 太久沒有回答。'],
  fail_offline: ['There was no connection to the AI.', '連不上 AI。'],
  fail_too_long: ['The question was too long for this model.', '問題太長，這個模型無法處理。'],
  fail_model: ['The chosen model is not available.', '選用的模型目前不能使用。'],
  fail_unreadable: ['The answer could not be read.', 'AI 的回答無法讀取。'],
  fail_other: ['The AI did not answer.', 'AI 沒有回答。'],
  act_buy: ['Buy: expects a rise', '買進：看漲'],
  act_sell: ['Sell: expects a fall', '賣出：看跌'],
  act_hold: ['Wait: no good chance yet', '觀望：還沒有好機會'],
  act_keep: ['Keep the trade', '續抱這筆交易'],
  act_close: ['Close the trade', '平倉'],
  short_buy: ['Buy', '買進'],
  short_sell: ['Sell', '賣出'],
  short_hold: ['Wait', '觀望'],
  short_keep: ['Keep', '續抱'],
  short_close: ['Close', '平倉'],
  short_not: ['Not opened', '未開倉'],
  sure: ['{n} sure', '把握 {n}'],
  wrongIf: ['Wrong if: {what}', '看錯的標準：{what}'],
  traded: ['The trade was opened', '已經開倉'],
  didClose: ['The trade was closed', '已經平倉'],
  notTraded: ['No trade was opened: {why}', '沒有開倉：{why}'],
  notClosed: ['The trade stays open: {why}', '沒有平倉：{why}'],
  closedNow: ['No new trade here for now: {why}', '這裡暫時不開新交易：{why}'],
  closedAlways: [
    'MATS will hardly ever trade here. A trade costs {cost}, and even at its liveliest hour the price usually moves only {move} in 4 hours. Choose other markets as well.',
    'MATS 幾乎不會在這裡開倉。一筆交易的成本是 {cost}，但就算在最活躍的時段，價格 4 小時平常也只動 {move}。請再選其他市場。',
  ],
  explain: ['Explain simply', '用白話解釋'],
  explaining: ['Putting it into plain words… {time}', '正在用白話整理… {time}'],
  aiOriginal: ['The AI’s own words', 'AI 的原文'],

  // Why a trade was not made
  no_both: ['to buy, {buy}; to sell, {sell}', '買進：{buy}；賣出：{sell}'],
  no_limit: ['your loss limit is reached', '已經達到虧損上限'],
  no_unknown: ['Hyperliquid has not said what is in the account', 'Hyperliquid 還沒有回覆帳戶餘額'],
  no_funds: ['there is not enough free money for the smallest order of $10', '可用的錢不夠最小的 $10 訂單'],
  no_most: ['the most you allow in use at one time is already in use', '同時使用的金額已經到達你設定的上限'],
  no_exam: ['the {who} has not passed its exam with this AI yet, and until then real money is not touched', '{who}還沒有用這個 AI 通過考試，通過之前不動用真錢'],
  no_rule: ['your rule says “{rule}”', '你的規則：「{rule}」'],
  no_rules: ['one of your rules forbids it', '違反你的規則'],
  no_own: ['you have a trade of your own in this market', '你自己在這個市場已有倉位'],
  no_rest_gain: ['the last trade like it has just taken its profit; the next one waits {hours} h', '上一筆同方向的交易剛剛獲利，再等 {hours} 小時'],
  no_rest_loss: ['the last trade like it has just lost; the next one waits {hours} h', '上一筆同方向的交易剛剛虧損，再等 {hours} 小時'],
  no_rest_two: ['the last two trades like it lost; the next one waits {hours} h', '上兩筆同方向的交易都虧損，再等 {hours} 小時'],
  no_losing: ['trades like it won only {won} of {n} times here in 60 days', '這裡 60 天內同方向的 {n} 筆交易只贏了 {won} 筆'],
  no_same: ['it would be the same bet as the open trade in {market}: the two move together', '這和{market}的交易是同一個賭注，兩者漲跌一致'],
  no_doubted: ['the Doubter has just said no, and that holds for {minutes} more min', '質疑者剛剛否決，這個決定還會維持 {minutes} 分鐘'],
  no_data: ['too little is known to decide', '資料太少，無法判斷'],
  no_cost: ['the price will probably move only {move} in 4 hours, and a trade costs {cost}', '4 小時內大約只會動 {move}，但一筆交易的成本是 {cost}'],
  no_against: ['the market is going the other way', '市場正往反方向走'],
  no_long: ['the long way points the other way: {month} in 30 days, {quarter} in 90 days', '長期方向相反：30 天 {month}，90 天 {quarter}'],
  no_odds: ['after hours like this one the price mostly went the other way ({n} cases)', '過去相似的 {n} 次，價格多半往反方向走'],
  no_tide: ['the price has just run {move} the other way in 4 hours', '價格 4 小時內剛往反方向走了 {move}'],
  no_team: ['the others do not stand behind it', '其他成員不支持'],
  no_record: ['the Leader was wrong too often lately', '決策主管最近太常看錯'],
  no_moved: ['the price moved {move} while the team was thinking', '團隊思考期間，價格已經動了 {move}'],
  no_doubter: ['the Doubter said no. {why}', '質疑者否決。{why}'],
  no_silence: ['the Doubter did not answer, and nothing is opened unexamined', '質疑者沒有回答，未經檢查的交易不會開'],
  no_order: ['the order did not go through', '下單沒有成功'],
  no_open: ['this market already has an open trade', '這個市場已經有進行中的交易'],
  no_paused: ['you paused MATS or changed its settings before the order was sent', '下單前你按了暫停或改了設定'],
  no_stop: ['Hyperliquid did not take a stop-loss, so MATS stays out for a day', 'Hyperliquid 沒有接受停損，所以 MATS 一天內不開新倉'],
  no_key: ['Hyperliquid no longer accepts the connection; connect your account again', 'Hyperliquid 不再接受這個連接，請重新連接帳戶'],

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
  help_exam: [
    'Before it counts, every agent answers exam questions with fixed right answers: does it read the figures correctly, obey the rules and invent nothing?',
    '每位成員都要先考試，題目有固定答案：數字有沒有讀對、有沒有守規矩、有沒有亂編。',
  ],
  help_rightCalls: [
    'Four hours after every opinion MATS looks at the real price: this is how often it was right. Nobody can always be right about prices.',
    '每個看法四小時後，MATS 會對照真實價格，這就是看對的次數。沒有人能永遠看對價格。',
  ],
  help_voice: ['How much its opinion counts. Whoever is right more often is heard more.', '它的意見有多少份量。越常看對，份量越重。'],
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
  whyKept: ['Why it is kept', '續抱的理由'],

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

  // History
  historyTitle: ['Past trades', '交易紀錄'],
  openedOn: ['Opened', '開倉'],
  heldFor: ['Held for', '持有時間'],
  entryExit: ['Price in and out', '進出場價格'],
  whyClosed: ['Why it was closed', '平倉的理由'],
  learned: ['The Assistant’s review', '助理的檢討'],
  deleteTrade: ['Delete from the history', '從紀錄刪除'],
  deleteTitle: ['Delete this trade from the history?', '從紀錄刪除這筆交易？'],
  deleteText: ['The numbers above change too. This cannot be undone.', '上面的成績也會改變，而且無法復原。'],
  deleteDo: ['Delete', '刪除'],
  page: ['Page {a} of {b}', '第 {a} / {b} 頁'],

  // How the team gets better
  advancedTitle: ['How MATS gets better', 'MATS 如何進步'],
  advancedText: ['Every opinion is compared with the real price, and every agent works on itself.', '每個看法都會對照真實價格，每位成員都會自我改進。'],
  judgedViews: ['Opinions checked', '已對照的看法'],
  examsPassed: ['Exams passed', '通過考試'],
  notesImproved: ['Own improvements', '自我改進'],
  betterTitle: ['How it works', '怎麼做到'],
  better1: [
    'Every opinion is compared with the price four hours later. Whoever is right more often is heard more; whoever is wrong too often is not counted.',
    '每個看法四小時後都會對照價格。越常看對，份量越重；太常看錯，就暫不採計。',
  ],
  better2: [
    'Every agent takes an exam with your AI model. What it gets wrong becomes a note to itself. A new note stays only when the next exam is better.',
    '每位成員會用你的 AI 模型考試。做錯的地方會變成寫給自己的筆記；下一次考得更好，筆記才會保留。',
  ],
  better3: [
    'Every model has its own limits: how many markets in one question, how long to think. They follow from what it really answered.',
    '每個模型都有自己的限度：一題放幾個市場、可以想多久，都依照它的實際表現調整。',
  ],
  // Upgrades
  upTitle: ['MATS upgrades itself', 'MATS 自動升級'],
  upText: [
    'When your AI gets a newer model, that model sits the exam and takes over only if it does at least as well. Your AI may also improve MATS itself: on a copy, and only what passes every test and the exam comes into use. After a week on trial it stays, or it is taken back.',
    '你的 AI 推出新模型時，會先考試，成績不輸舊模型才接手。你的 AI 也可以改進 MATS 本身：先在複本上修改，通過所有測試與考試才會啟用。試用一週後，好的留下，變差就自動還原。',
  ],
  upLocked: ['Locked for good: orders, stop-losses, your limits, your keys, the records and the exam.', '永久鎖定：下單、停損、你的上限、你的金鑰、成績紀錄，以及考試本身。'],
  upCost: [
    'This asks your AI about 7 questions for a newer model and about 20 for a change of the program, at most once a week.',
    '會使用你的 AI 額度：新模型約 7 題，改進程式約 20 題，一週最多一次。',
  ],
  upModel: ['{to} instead of {from}', '{to} 取代 {from}'],
  upProgram: ['An improvement of the program', '改進程式'],
  up_offered: ['New', '有新模型'],
  up_testing: ['Being tested', '測試中'],
  up_trial: ['On trial', '試用中'],
  up_kept: ['Kept', '已採用'],
  up_back: ['Taken back', '已還原'],
  up_refused: ['Not adopted', '未採用'],
  upScores: ['Exam {a} → {b}', '考試 {a} → {b}'],
  upWhy_exam: ['It did worse in the exam.', '考試成績比較差。'],
  upWhy_inexact: ['Its answers became less exact.', '回答變得不夠精確。'],
  upWhy_silent: ['Too many questions had no answer.', '太多問題沒有得到回答。'],
  upWhy_record: ['The price proved it wrong too often.', '對照價格後，看錯的次數太多。'],
  upWhy_owner: ['You took it back.', '你已將它還原。'],
  upWhy_crash: ['MATS could not work with it.', 'MATS 用它無法運作，已自動還原。'],
  upWhy_gone: ['The old model is no longer offered.', '舊模型已經下架。'],
  upWhy_update: ['A new version of MATS took its place.', '已由 MATS 新版本取代。'],
  upWhy_nothing: ['Your AI found nothing worth changing.', '你的 AI 認為沒有需要修改的地方。'],
  upWhy_unreadable: ['The proposal could not be used.', '提出的修改無法使用。'],
  upWhy_forbidden: ['It wanted to change something that is locked.', '它想更改已鎖定的部分。'],
  upWhy_tests: ['It did not pass the tests.', '沒有通過測試。'],
  upWhy_changed: ['You changed files of MATS meanwhile.', '你在這段期間改過 MATS 的檔案。'],
  upWhy_failed: ['It could not be used on this computer.', '無法在這台電腦上使用。'],
  upStage_tests: ['The tests are running. This takes a few minutes; trading goes on.', '正在執行測試，需要幾分鐘；交易照常進行。'],
  upStage_writing: ['Your AI is working on an improvement.', '你的 AI 正在撰寫改進。'],
  upStage_exam: ['Old and new are sitting the same exam.', '新舊版本正在考同一份試卷。'],
  upExamOf: ['The newer model is sitting the exam of {who}.', '新模型正在考「{who}」的試卷。'],
  upLooked: ['Last looked {ago}.', '上次檢查：{ago}。'],
  upNever: ['Not looked yet.', '還沒檢查過。'],
  upLook: ['Look now', '立即檢查'],
  upTry: ['Try it', '試用'],
  upBack: ['Take back', '還原'],
  upNo_no_git: [
    'Your AI cannot change the program here, because this computer has no git. Install it from git-scm.com and start MATS again. Newer models work all the same.',
    '這台電腦沒有安裝 git，AI 無法改進程式。從 git-scm.com 安裝後，重新啟動 MATS 即可。新模型不受影響。',
  ],
  upNo_no_branch: ['Your AI cannot change the program: the folder shows an old state of MATS.', 'AI 無法改進程式：資料夾目前是 MATS 的舊狀態。'],
  upNo_own_changes: [
    'You have changed files of MATS yourself. Commit them, and your AI can improve the program again.',
    '你自己改過 MATS 的檔案。提交（commit）之後，AI 才能繼續改進程式。',
  ],
  upNo_no_keeper: ['Start MATS with “npm start” to let your AI improve the program.', '用「npm start」啟動 MATS，AI 才能改進程式。'],

  rulesTitle: ['Safety rules that are always on', '永遠開啟的安全規則'],
  rule1: ['Each trade has its own deposit. A loss cannot reach the rest of your account.', '每筆交易的保證金各自獨立，虧損不會動到帳戶其他資金。'],
  rule2: ['An order that got no answer is never sent twice.', '沒有收到回覆的訂單，不會重複送出。'],
  rule3: ['No agent can change these rules, your limits or its own exam.', '任何成員都不能更改這些規則、你的上限，或自己的考試。'],
  rule4: [
    'Nothing new is opened after a loss of {a} in one day. After a fall of {b} from the best moment, MATS pauses itself.',
    '一天虧損 {a} 就不再開新交易；從最高點下跌 {b}，MATS 會自動暫停。',
  ],
  rule5: ['Real money is only used after the Leader and the Doubter have passed their exam with your AI.', '決策主管和質疑者用你的 AI 通過考試之後，才會動用真錢。'],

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
  aiHere: ['On this computer or in the cloud', '本機或雲端'],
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
  signingIn: ['Signing in…', '登入中…'],
  installingNow: ['Installing…', '安裝中…'],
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
  practiceSoFar: ['Your practice so far', '你的練習成績'],
  practiceNone: ['No practice trade has finished yet. {need} of them show you well how MATS trades.', '還沒有結束的練習交易。建議先看滿 {need} 筆，了解 MATS 怎麼交易。'],
  practiceFew: ['{n} trades finished: {money} after fees. {need} of them show you well how MATS trades.', '已結束 {n} 筆，扣手續費後 {money}。建議先看滿 {need} 筆，了解 MATS 怎麼交易。'],
  practiceDone: ['{n} trades finished: {money} after fees.', '已結束 {n} 筆，扣手續費後 {money}。'],
  realTick: ['I know that I can lose this money.', '我知道我可能會虧掉這些錢。'],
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
  realBadge: ['Real money', '使用真錢'],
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
  setReport: ['Daily profit and loss report', '每日損益報告'],
  setReportText: [
    'Soon after midnight MATS saves a report of the day before in the folder data/reports: the result, the curve and every trade, in percent only.',
    '午夜過後，MATS 會把前一天的報告存進 data/reports 資料夾：損益、曲線和每筆交易，只顯示百分比，不顯示金額。',
  ],
  reportsTitle: ['Daily reports', '每日報告'],
  reportsText: ['Every day as a page to show or to keep. Percent only, no amounts.', '把每一天變成一份可以分享或保存的報告。只有百分比，沒有金額。'],
  reportsTextOn: ['Saved every night in data/reports. Percent only, no amounts.', '每晚自動存進 data/reports。只有百分比，沒有金額。'],
  reportCount: ['{n} trades, {won} won', '{n} 筆，{won} 筆獲利'],
  reportOpen: ['Open', '開啟'],
  reportSave: ['Save {day} as a PDF', '將 {day} 存成 PDF'],
  setMore: ['More', '更多'],
  setToken: ['MATS access token', 'MATS 存取權杖'],
  setTokenText: ['Only needed when MATS runs on another computer with a token.', '只有當 MATS 在其他電腦上並設有權杖時才需要。'],
  optional: ['Optional', '選填'],
  setForget: ['Start over', '重新開始'],
  setForgetText: ['Deletes the practice trades and everything the team has learned. Real trades and your settings stay.', '刪除練習交易，以及團隊學到的一切。真實交易和你的設定會保留。'],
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
  err_shutting_down: ['MATS is being turned off.', 'MATS 正在關閉。'],
  err_real_mode: ['Go back to practice first.', '請先改回練習。'],
  err_open_trades: ['Close the open trades first.', '請先平倉進行中的交易。'],
  err_not_back: ['It cannot be taken back: files of MATS have changed since.', '無法還原：MATS 的檔案後來又改過。'],
  err_not_closed: ['Not everything was closed. What is still in the list is open and keeps its stop-loss. Try again.', '沒有全部平倉成功。還在清單裡的交易仍在進行，停損也還在。請再試一次。'],
  err_cannot_print: ['No browser on this computer could make the PDF. Open the report and print it instead.', '這台電腦沒有瀏覽器可以製作 PDF，請開啟報告後自行列印。'],
  err_not_found: ['It is no longer there.', '已經不存在。'],
  err_no_report: ['There is no report for this day: nothing is known about what the account was worth when it began.', '這一天沒有報告：不知道當天開始時帳戶有多少錢。'],
  err_no_data: ['Hyperliquid did not answer. Try again in a moment.', 'Hyperliquid 沒有回應，請稍後再試。'],
  err_bad_value: ['This value cannot be saved.', '這個值無法儲存。'],
  footer: ['Trading carries risk. Only use money you can afford to lose.', '交易有風險，請只用虧得起的錢。'],
} as const satisfies Record<string, readonly [string, string]>;

export type TextKey = keyof typeof TEXT;
type Vars = Record<string, string | number>;

const hasText = (key: string): key is TextKey => key in TEXT;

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
