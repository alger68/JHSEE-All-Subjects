import { summarizeSkills, updateSkillStats } from './core/analytics.js';
import { daysUntil, levelQuestionPool, makeBossQuestions, pickLevelQuestions, pickQuickExam, taipeiDate } from './core/app-model.js';
import { PERSONAL_DIAGNOSTIC } from './core/personalization.js';
import { adaptiveDashboard, calculateSubjectWeights, defaultSkillProfile, generationBrief, recordAdaptiveAttempt, refreshPriorities, skillIdentity } from './core/adaptive-learning.js';
import { mergeAiWithFallback, requestAiQuestions } from './core/ai-question-client.js';
import { AI_SERVICE_URL } from './config/ai-service.js';
import { answerBattle, createBattle, finishBattle } from './core/battle.js';
import { createSession, answerSession, remainingSeconds, finishSession, validateSession, isAnswerableQuestion } from './core/exam-session.js';
import { OFFICIAL_PAPERS, getOfficialQuestions } from './config/official-papers.js';
import { clock, renderExamCenter, renderPaperSetup, renderSession, renderSessionResults } from './ui/exam-views.js';
import { renderExamCheck } from './ui/exam-check.js';
import { officialLayout, renderOfficialAudio, renderOfficialQuestion } from './ui/official-reader.js';
import { rewardPlayer } from './core/game-state.js';
import { recordWrong, recordUncertain, reviewWrong, dueWrongQuestions, setWrongReason } from './core/mastery.js';
import { createQuestionBank } from './core/question-bank.js';
import { orderPracticeChoices } from './core/choice-order.js';
import { recentQuestionIds, recentQuestionFingerprints, recentAvoidQuestions } from './core/question-diversity.js';
import { loadSupplementalQuestionPacks } from './core/question-pack-loader.js';
import { createQuestionRegistry } from './core/question-registry.js';
import { createQuestionProvider } from './core/question-provider.js';
import { migrateWrongQuestions, recordReviewEvidence } from './core/review-state.js';
import { buildEnglishSpeechText, englishVoices, voiceKey, getEnglishSpeechRate, setEnglishSpeechRate, getEnglishVoicePreference, setEnglishVoicePreference, speakEnglish, stopEnglishSpeech } from './core/english-tts.js';
import { claimDailyChest, migrateDailyQuest, questProgress, updateDailyQuest } from './core/quests.js';
import { createStore } from './core/storage.js';
import { applyResetMode, aiAllowance, recordAiUsage, buildSevenDayTrend, buildParentSummary, buildErrorReasonStats, pickDiagnosticQuestions, buildDiagnosticBaseline, compareLearningCycles } from './core/learning-cycle.js';
import { buildMockWarRoom, buildMockAdjustedDiagnostic, normalizeMockExamRecord, normalizeMockErrorImport, buildSevenDayRepairPlan, repairTopicMatchesQuestion, recordRepairProgress, applyRepairProgress, buildCoverageReport } from './core/cap-war-room.js';
import { buildPlacementModel } from './core/admission-placement.js';
import { renderAdmissionPlacement } from './ui/admission-view.js';
import { renderStudyNotes } from './ui/notes-view.js';
import {
  buildPrintPaper,
  normalizePrintCount,
  normalizePrintSubject,
  renderAnswerSheetHtml,
  renderExamSheetHtml
} from './core/print-paper.js';
import { renderPrintBuilder } from './ui/print-view.js';
import { createRouter } from './router.js';
import { isFocusMode } from './ui/focus-mode.js';
import { renderAppShell } from './ui/app-shell.js';
import { SUBJECTS } from './config/subjects.js';
import {
  renderAnalysis, renderBattle, renderLobby,
  renderProfile, renderResults, renderRevenge, renderWorld
} from './ui/views.js';

const app = document.querySelector('#app');
const store = createStore();
let state = store.load();
let bank;
let registry;
let provider;
let router;
let feedback = null;
let questionMap = new Map();
let toastTimer;
let aiRemediationInFlight = false;
let notesSearchQuery = '';
const printState = {
  subject: 'all',
  count: 10,
  seq: 0,
  paper: null,
  previewMode: 'exam',
  lastPrintedKind: 'exam'
};

function ensurePrintPaper(force = false, { excludePrevious = false } = {}) {
  if (!force && printState.paper && printState.paper.subject === printState.subject && printState.paper.requestedCount === printState.count) {
    return printState.paper;
  }
  const excludeQuestionIds = excludePrevious && printState.paper?.questions
    ? printState.paper.questions.map((q) => q.id)
    : [];
  printState.seq += 1;
  printState.paper = buildPrintPaper(bank?.all?.() ?? [], {
    subject: printState.subject,
    count: printState.count,
    date: taipeiDate(),
    seq: printState.seq,
    excludeQuestionIds
  });
  return printState.paper;
}

function syncPrintSheetRoot(kind = 'exam') {
  const paper = ensurePrintPaper(false);
  let root = document.getElementById('print-sheet-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'print-sheet-root';
    root.className = 'print-sheet-root';
    root.setAttribute('aria-hidden', 'true');
    document.body.append(root);
  }
  root.innerHTML = kind === 'answer' ? renderAnswerSheetHtml(paper) : renderExamSheetHtml(paper);
  return root;
}

function clearPrintSheetRoot() {
  document.body.classList.remove('has-print-sheet', 'is-printing-sheet');
  document.getElementById('print-sheet-root')?.remove();
}

function triggerPrintSheet(kind = 'exam') {
  const paper = ensurePrintPaper(false);
  if (!paper?.count) {
    showToast('目前沒有可列印的題目，請調整條件。');
    return;
  }
  const safeKind = kind === 'answer' ? 'answer' : 'exam';
  printState.lastPrintedKind = safeKind;
  syncPrintSheetRoot(safeKind);
  document.body.classList.add('has-print-sheet', 'is-printing-sheet');
  const cleanup = () => {
    document.body.classList.remove('is-printing-sheet');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  setTimeout(cleanup, 1500);
}

const currentDiagnostic=()=>buildMockAdjustedDiagnostic(PERSONAL_DIAGNOSTIC,state.mockExamRecords??[]);
const currentMockWarRoom=()=>buildMockWarRoom(state.mockExamRecords??[],PERSONAL_DIAGNOSTIC.subjectWeights);
function ensureRepairPlan(){
  const mockId=currentMockWarRoom().latest?.id;
  if(!mockId){state.repairPlan=null;return;}
  if(state.repairPlan?.mockId!==mockId||!state.repairPlan?.startedOn){
    state.repairPlan={mockId,startedOn:taipeiDate(),progress:{}};
  }
}
const currentRepairPlan=()=>{
  const room=currentMockWarRoom();
  if(!room.latest)return [];
  const plan=state.repairPlan?.mockId===room.latest.id?state.repairPlan:null;
  const days=buildSevenDayRepairPlan(room,plan?.startedOn??taipeiDate());
  return applyRepairProgress(days,plan,room.latest.id).map(day=>({...day,tasks:day.tasks.map(task=>({
    ...task,
    topicAvailable:!task.topic||bank?.all?.().some(question=>
      question.subject===task.subject&&question.examAligned&&repairTopicMatchesQuestion(question,task.topic)
    )
  }))}));
};
const todayRepairTask=()=>currentRepairPlan().find(day=>day.date===taipeiDate())?.tasks.find(task=>!task.completed)??null;
const dueReviewItems=()=>dueWrongQuestions(state.wrongQuestions,taipeiDate())
  .filter(item=>questionMap.has(item.questionId));
function todayAction(){
  if(state.activeExam)return {kind:'practice',label:'繼續尚未交卷的練習',reason:'接著完成這一回，再查看答錯原因。',href:'#/exam'};
  const due=dueReviewItems().length;
  if(due)return {kind:'review',label:`複習 ${due} 題到期錯題`,reason:'先確認之前錯過的觀念，答題後再看下一項任務。',href:'#/revenge'};
  const task=todayRepairTask();
  if(task)return {kind:'practice',label:`練 ${SUBJECTS[task.subject].name}・${task.questionTarget-task.answered} 題`,reason:`依自己的模考結果補強${task.topic?`「${task.topic}」`:SUBJECTS[task.subject].name}，交卷後才計入進度。`,action:'start-today-practice'};
  if(!(state.answerHistory??[]).length&&!(state.mockExamRecords??[]).length)return {kind:'practice',label:'開始今日 10 題',reason:'先用五科題找出起點；交卷後再看弱點與 AI 補強。',action:'start-today-practice'};
  return {kind:'practice',label:'開始今日 10 題',reason:'約 20 分鐘，系統會依作答紀錄安排下一次練習。',action:'start-today-practice'};
}
const currentCoverage=()=>buildCoverageReport(bank?.all?.()??[],state.answerHistory??[]);
const aiAvoidExamples=()=>{
  const recentAnswered=(state.answerHistory??[]).slice(-20)
    .map(item=>questionMap.get(item.questionId)).filter(Boolean);
  const cached=(state.generatedQuestions??[]).slice(-12);
  const seen=new Set(),merged=[];
  for(const q of [...recentAnswered,...cached]){
    if(!q?.id||seen.has(q.id))continue;
    seen.add(q.id);merged.push(q);
  }
  return recentAvoidQuestions(merged,8);
};

async function generateProviderAi({target,sourceQuestion,avoidQuestions=[],count=1}={}){
  if(!AI_SERVICE_URL||!sourceQuestion)return null;
  const profile={
    ...defaultSkillProfile(sourceQuestion),
    ...target,
    subject:target?.subject??sourceQuestion.subject,
    domain:target?.domain??sourceQuestion.domain??sourceQuestion.examProfile?.domain,
    competency:target?.competency??sourceQuestion.competency??sourceQuestion.examProfile?.competency,
    subSkill:target?.subSkill??sourceQuestion.questionType,
    mastery:target?.mastery??60,
    priorityScore:target?.priorityScore??60
  };
  return requestAiQuestions({
    endpoint:AI_SERVICE_URL,
    brief:generationBrief(profile,sourceQuestion),
    sourceQuestion,
    avoidQuestions,
    count
  });
}

function rebuildQuestionRuntime(){
  registry=createQuestionRegistry(bank?.all?.()??[]);
  registry.registerQuestions(
    (state.generatedQuestions??[]).filter(isAnswerableQuestion),
    {sourceKind:'ai-cache'}
  );
  registry.registerQuestions(
    OFFICIAL_PAPERS.flatMap(getOfficialQuestions),
    {sourceKind:'official',variantEligible:false,lookupOnly:true}
  );
  provider=createQuestionProvider({registry,generateAi:generateProviderAi});
  questionMap=new Map(registry.allLookupQuestions().map(question=>[question.id,question]));
  state.wrongQuestions=migrateWrongQuestions(state.wrongQuestions??[],questionMap);
}

function practiceProviderContext({count=10,shuffle=false}={}){
  return {
    today:taipeiDate(),
    recentIds:recentQuestionIds(state.answerHistory??[],30),
    recentFingerprints:recentQuestionFingerprints(state.answerHistory??[],questionMap,30),
    recentVariationForms:(state.answerHistory??[]).slice(-6)
      .map(row=>questionMap.get(row.questionId)?.variationForm)
      .filter(Boolean),
    excludeIds:new Set(),
    excludeFingerprints:new Set(),
    skills:state.adaptiveSkills??{},
    subjectWeights:state.adaptiveSubjectWeights,
    diagnostic:currentDiagnostic(),
    hasAdaptiveData:Object.keys(state.adaptiveSkills??{}).length>0,
    rng:shuffle?Math.random:()=>0.5,
    count
  };
}

function reviewProviderContext(item){
  return {
    today:taipeiDate(),
    recentIds:recentQuestionIds(state.answerHistory??[],30),
    recentFingerprints:recentQuestionFingerprints(state.answerHistory??[],questionMap,30),
    recentVariationForms:(item?.variantHistory??[]).slice(-3).map(row=>row.variationForm).filter(Boolean),
    excludeIds:new Set(),
    excludeFingerprints:new Set(),
    skills:state.adaptiveSkills??{},
    subjectWeights:state.adaptiveSubjectWeights,
    allowAi:Boolean(AI_SERVICE_URL),
    aiAllowance:aiAllowance(state.aiUsage,taipeiDate(),2),
    aiCount:2,
    avoidQuestions:aiAvoidExamples()
  };
}

function mergeAcceptedGeneratedQuestions(accepted=[]){
  if(!accepted.length)return;
  const known=new Map((state.generatedQuestions??[]).filter(isAnswerableQuestion).map(question=>[question.id,question]));
  for(const question of accepted)known.set(question.id,question);
  state.generatedQuestions=[...known.values()].slice(-200);
  questionMap=new Map(registry.allLookupQuestions().map(question=>[question.id,question]));
}


function showToast(message) {
  document.querySelector('.toast')?.remove();
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  document.body.append(toast);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.remove(), 2600);
}

function save() {
  const result = store.save(state);
  if (!result.ok) showToast('這次進度暫時無法儲存，請保持頁面開啟。');
}

function ensureDailyQuest() {
  const date = taipeiDate();
  const migrated = migrateDailyQuest(state.dailyQuest, date, state.wrongQuestions.filter(item=>!item.resolved).length);
  if (migrated !== state.dailyQuest) {
    state.dailyQuest = migrated;
    save();
  }
}

function ensureBattle(subject, levelId, mode) {
  const active = state.activeRun;
  if (active?.subject === subject && active?.levelId === levelId && active?.battle?.status === 'active') return active.battle;
  const levelNumber = Number(String(levelId).split('-').at(-1));
  const questions = mode === 'boss'
    ? makeBossQuestions(bank, subject, 10,Math.random,state.answerHistory??[])
    : pickLevelQuestions(bank, subject, levelNumber,state.adventureRoundSize===5?5:10,Math.random,state.answerHistory??[]);
  const battle = createBattle(questions.map(orderPracticeChoices), mode);
  state.activeRun = { kind: mode, subject, levelId, battle };
  feedback = null;
  save();
  return battle;
}

function ensureExam() {
  if (!state.activeExam) {
    state.activeExam = createSession(pickQuickExam(bank, 2), { title:'五科基礎短練習',kind:'quick-exam',durationMinutes:20,choiceOrderVersion:2,attemptNumber:1+(state.examAttemptCounts?.['五科基礎短練習']??0) });
    save();
  }
  return state.activeExam;
}

const questionForOrder = (question, version) => version===2 ? orderPracticeChoices(question) : question;
const sessionQuestions = (session) => (session?.questionIds??[]).map(id=>questionMap.get(id)).filter(Boolean).map(q=>questionForOrder(q,session.choiceOrderVersion));
const paperFor = (session) => OFFICIAL_PAPERS.find(p=>p.id===session?.paperId);
const reviewEntries = () => state.wrongQuestions
  .map((entry) => ({ ...entry, ...questionMap.get(entry.questionId), available: questionMap.has(entry.questionId) }))
  .sort((a,b)=>String(a.nextReview??'').localeCompare(String(b.nextReview??'')));
const renderReport = (result) => result
  ? renderSessionResults({result,questions:result.items.map(x=>questionMap.get(x.id)).filter(Boolean).map(q=>questionForOrder(q,result.choiceOrderVersion)),paper:paperFor(result),wrongQuestions:state.wrongQuestions})
  : '<div class="app-shell"><h1>此份完整報告已不在最近 10 份紀錄中</h1><a href="#/exam-center">返回會考中心</a></div>';

function renderRoute(scroll = true) {
  stopEnglishSpeech();
  try {
    const match = router.resolve(window.location.hash || '#/');
    const focusMode = isFocusMode(match.route, state.activeExam);
    document.body.classList.toggle('focus-mode', focusMode);
    const preserved = new Map([...app.querySelectorAll('[data-preserve]')].map(node=>[node.dataset.preserve,node]));
    const content = match.handler(match.params);
    app.innerHTML = focusMode ? content : renderAppShell(content, match.route);
    for (const replacement of app.querySelectorAll('[data-preserve]')) {
      const previous=preserved.get(replacement.dataset.preserve);
      if(previous) replacement.replaceWith(previous);
    }
    syncOfficialAudio();
    syncEnglishVoiceOptions();
    if (match.route === '#/print') {
      syncPrintSheetRoot(printState.lastPrintedKind);
      document.body.classList.add('has-print-sheet');
    } else {
      clearPrintSheetRoot();
    }
    if (scroll === true) window.scrollTo({ top: 0, behavior: 'instant' });
    if (match.route === '#/exam-check') app.querySelector('h1')?.focus({ preventScroll: true });
    const mockDate=app.querySelector('#mock-date');if(mockDate&&!mockDate.value)mockDate.value=taipeiDate();
  } catch (error) {
    document.body.classList.remove('focus-mode');
    console.error(error);
    app.innerHTML = '<section class="fatal-state"><span>🛠️</span><h1>冒險暫時中斷</h1><p>請重新整理頁面或返回首頁。原有學習紀錄仍保存在這台裝置。</p><a href="#/">返回首頁</a></section>';
  }
}

function syncEnglishVoiceOptions() {
  const selects=[...document.querySelectorAll('[data-english-tts-voice]')];
  if(!selects.length)return;
  const preferred=getEnglishVoicePreference();
  const voices=englishVoices(globalThis.speechSynthesis?.getVoices?.()??[]);
  for(const select of selects){
    const previous=select.value;
    select.innerHTML='<option value="">自動（推薦）</option>'+voices.map((voice,index)=>{
      const key=voiceKey(voice);
      const label=`${index===0?'★ ':''}${voice.name}・${String(voice.lang||'').replace(/_/g,'-')}`;
      const option=document.createElement('option');
      option.value=key;option.textContent=label;
      return option.outerHTML;
    }).join('');
    select.value=voices.some(voice=>voiceKey(voice)===preferred)?preferred:'';
    if(!preferred&&previous)select.value=previous;
  }
}

globalThis.speechSynthesis?.addEventListener?.('voiceschanged',syncEnglishVoiceOptions);

// The audio player lives outside the re-rendered application. Answering,
// jumping questions and the submission check never detach or restart it.
function syncOfficialAudio() {
  const session=state.activeExam,paper=paperFor(session);
  let dock=document.getElementById('official-listening-player');
  if(paper?.section!=='listening') {
    const audio=dock?.querySelector('audio');if(audio&&!audio.paused)audio.pause();
    dock?.remove();return;
  }
  if(dock?.dataset.sessionId===session.id)return;
  const previousAudio=dock?.querySelector('audio');if(previousAudio&&!previousAudio.paused)previousAudio.pause();
  dock?.remove();dock=document.createElement('aside');
  dock.id='official-listening-player';dock.dataset.sessionId=session.id;
  dock.innerHTML=renderOfficialAudio(paper,session);app.before(dock);
}

function routes() {
  return {
    '#/': () => {
      ensureDailyQuest();
      const quest = { ...questProgress(state.dailyQuest), chestClaimed: state.dailyQuest.chestClaimed };
      const practiced=recentQuestionIds(state.answerHistory??[],1000);
      const worldStats=Object.fromEntries(Object.keys(SUBJECTS).map(subject=>{
        const pool=bank.filter({subject});
        return [subject,{total:pool.length,practiced:pool.filter(q=>practiced.has(q.id)).length}];
      }));
      return renderLobby({ player: state.player, countdown: daysUntil('2027-05-15'), quest, wrongCount: state.wrongQuestions.filter((item) => !item.resolved).length, subjectProgress: state.subjectProgress, todayAction:todayAction(),worldStats });
    },
    '#/world/:subject': ({ subject }) => {
      const world = SUBJECTS[subject] ? subject : 'math';
      const pools=[1,2,3].map(level=>levelQuestionPool(bank,world,level));
      const practiced=recentQuestionIds(state.answerHistory??[],1000);
      return renderWorld({ subject: world, levelProgress: state.levelProgress,
        levelPoolSizes:pools.map(pool=>pool.length),
        levelPracticedCounts:pools.map(pool=>pool.filter(q=>practiced.has(q.id)).length),
        roundSize:state.adventureRoundSize===5?5:10,
        activeRoundSize:state.activeRun?.subject===world&&state.activeRun.kind==='normal'?state.activeRun.battle.questions.length:null
      });
    },
    '#/battle/:subject/:levelId': ({ subject, levelId }) => {
      const battle = ensureBattle(subject, levelId, 'normal');
      const question = battle.questions[Math.min(battle.index, battle.questions.length - 1)];
      return renderBattle({ subject, levelNumber: Number(String(levelId).split('-').at(-1)), battle, question, feedback, ttsRate:getEnglishSpeechRate() });
    },
    '#/boss/:subject': ({ subject }) => {
      const battle = ensureBattle(subject, `${subject}-boss`, 'boss');
      const question = battle.questions[Math.min(battle.index, battle.questions.length - 1)];
      return renderBattle({ subject, battle, question, feedback });
    },
    '#/results': () => state.lastResult ? renderResults(state.lastResult) : '<p>尚無挑戰結果。</p>',
    '#/revenge': () => renderRevenge({ date:taipeiDate(), items: reviewEntries() }),
    '#/analysis': () => renderAnalysis(summarizeSkills(state.skillStats, 3), {
      diagnostic: currentDiagnostic(),
      adaptive: adaptiveDashboard(state.adaptiveSkills, state.adaptiveSubjectWeights, taipeiDate()),
      trend: buildSevenDayTrend(state.answerHistory, taipeiDate()),
      errorReasons: buildErrorReasonStats(state.answerHistory,state.wrongQuestions),
      parentSummary: buildParentSummary({
        history:state.answerHistory,
        skills:state.adaptiveSkills,
        today:taipeiDate(),
        aiUsage:state.aiUsage,
        wrongQuestions:state.wrongQuestions
      }),
      cycleComparison: compareLearningCycles(state.learningCycles,state.adaptiveSkills),
      latestBaseline: state.diagnosticBaselines?.at(-1)??null
    }),
    '#/profile': () => renderProfile({
      player: state.player,
      aiUsage: state.aiUsage?.date===taipeiDate()?state.aiUsage:{date:taipeiDate(),count:0,limit:state.aiUsage?.limit??12},
      cycleCount: state.learningCycles?.length??0,
      currentCycleStartedOn: state.currentCycleStartedOn
    }),
    '#/exam': () => {
      const session = ensureExam();
      return renderSession({session,questions:sessionQuestions(session),paper:paperFor(session),remaining:remainingSeconds(session,Date.now()),ttsRate:getEnglishSpeechRate()});
    },
    '#/exam-check': () => state.activeExam
      ? renderExamCheck({session:state.activeExam,questions:sessionQuestions(state.activeExam),paper:paperFor(state.activeExam),remaining:remainingSeconds(state.activeExam,Date.now())})
      : renderExamCenter({papers:OFFICIAL_PAPERS,alignedCount:bank.filter({examAligned:true}).length,practiceCount:bank.all().length,reports:state.examReports,mockWarRoom:currentMockWarRoom(),repairPlan:currentRepairPlan(),coverage:currentCoverage()}),
    '#/exam-center': () => renderExamCenter({papers:OFFICIAL_PAPERS,activeSession:state.activeExam,attempts:state.attempts.filter(a=>a.title),reports:state.examReports,dueCount:dueReviewItems().length,alignedCount:bank.filter({examAligned:true}).length,practiceCount:bank.all().length,diagnostic:currentDiagnostic(),adaptive:adaptiveDashboard(state.adaptiveSkills,state.adaptiveSubjectWeights,taipeiDate()),mockWarRoom:currentMockWarRoom(),repairPlan:currentRepairPlan(),coverage:currentCoverage()}),
    '#/placement': () => {
      const room=currentMockWarRoom();
      const model=buildPlacementModel({
        profile:state.admissionProfile,
        latestMock:room.latest,
        adaptiveWeights:state.adaptiveSubjectWeights??room.studyWeights,
        adaptiveSkills:state.adaptiveSkills,
        today:taipeiDate()
      });
      return renderAdmissionPlacement({model,latestMock:room.latest});
    },
    '#/notes': () => renderStudyNotes({ activeNoteId: 'overview', searchQuery: notesSearchQuery }),
    '#/notes/:noteId': ({ noteId }) => renderStudyNotes({ activeNoteId: noteId, searchQuery: notesSearchQuery }),
    '#/print': () => renderPrintBuilder({
      subject: printState.subject,
      count: printState.count,
      paper: ensurePrintPaper(false),
      totalBankCount: bank?.all?.().length ?? 0,
      previewMode: printState.previewMode
    }),
    '#/paper/:paperId': ({paperId}) => renderPaperSetup(OFFICIAL_PAPERS.find(p=>p.id===paperId)),
    '#/exam-results': () => renderReport(state.lastExamResult),
    '#/exam-results/:reportId': ({reportId}) => renderReport(state.examReports.find(r=>r.sessionId===reportId))
  };
}

function settleBattle() {
  const active = state.activeRun;
  const result = finishBattle(active.battle);
  state.player = rewardPlayer(state.player, { exp: result.expGained, coins: result.coinsGained });
  if (active.kind === 'boss' && result.cleared) state.player.bossesDefeated += 1;
  const levelRecord = state.levelProgress[active.levelId] ?? {};
  state.levelProgress[active.levelId] = { cleared: Boolean(levelRecord.cleared || result.cleared), stars: Math.max(levelRecord.stars ?? 0, result.stars) };
  const subjectRecord = state.subjectProgress[active.subject] ?? {};
  state.subjectProgress[active.subject] = { ...subjectRecord, stars: Math.max(subjectRecord.stars ?? 0, result.stars) };
  state.dailyQuest = updateDailyQuest(state.dailyQuest, { type: 'round' }, taipeiDate());
  if (active.kind === 'boss') state.dailyQuest = updateDailyQuest(state.dailyQuest, { type: 'boss' }, taipeiDate());
  state.attempts = [...state.attempts, { subject: active.subject, mode: active.kind, accuracy: result.accuracy, at: new Date().toISOString() }].slice(-50);
  state.lastResult = { subject: active.subject, result };
  state.activeRun = null;
  feedback = null;
  save();
  window.location.hash = '#/results';
}

function handleBattleAnswer(choice) {
  const active = state.activeRun;
  if (!active || feedback) return;
  const question = active.battle.questions[active.battle.index];
  if (!question) return;
  const updated = answerBattle(active.battle, question, choice);
  const answer = updated.answers.at(-1);
  state.activeRun = { ...active, battle: updated };
  state.player.totalAnswered += 1;
  state.dailyQuest = updateDailyQuest(state.dailyQuest, { type: 'answered', subject: question.subject, correct: answer.correct }, taipeiDate());
  state.skillStats = updateSkillStats(state.skillStats, question, answer.correct);
  {
    const adaptive = recordAdaptiveAttempt(state.adaptiveSkills, state.answerHistory, question, {
      correct: answer.correct,
      selectedChoice: choice,
      sourceKind: active.kind === 'revenge' ? 'review' : 'practice',
      date: taipeiDate()
    });
    state.adaptiveSkills = adaptive.skills;
    state.answerHistory = adaptive.history;
    state.adaptiveSubjectWeights = calculateSubjectWeights(state.adaptiveSkills, state.adaptiveSubjectWeights, currentDiagnostic());
  }
  if (active.kind === 'revenge') {
    state.wrongQuestions = reviewWrong(state.wrongQuestions, question.id, answer.correct, taipeiDate());
    state.dailyQuest = updateDailyQuest(state.dailyQuest, { type: 'revenge' }, taipeiDate());
  } else if (!answer.correct) {
    state.wrongQuestions = recordWrong(state.wrongQuestions, question.id, taipeiDate());
  }
  feedback = { correct: answer.correct, explanation: question.explanation };
  save();
  renderRoute();
}

async function startRevenge(questionId) {
  const reviewItem=state.wrongQuestions.find(item=>item.questionId===questionId);
  if(!reviewItem) { showToast('找不到這筆錯題紀錄。'); return null; }

  const isAnchor=(reviewItem.originalReviewCount??0)===0&&(reviewItem.reviewStage??'anchor')==='anchor';
  if(isAnchor){
    const anchor=registry.getById(reviewItem.questionId);
    if(!anchor){showToast('這題資料目前無法載入，請重新整理後再試。');return null;}
    return startSession([anchor],{
      title:'單題複習・原題確認',
      kind:'review',
      paperId:anchor.paperId,
      durationMinutes:10,
      reviewItemIds:[reviewItem.questionId],
      reviewEvidenceByQuestionId:{
        [anchor.id]:{
          reviewQuestionId:reviewItem.questionId,
          evidenceKind:'anchor',
          fingerprint:anchor.fingerprint
        }
      }
    });
  }

  const selection=await provider.getReviewQuestion(reviewItem,reviewProviderContext(reviewItem));
  if(!selection.question) {
    showToast(selection.warning??'這個能力目前沒有足夠的新題。');
    return null;
  }
  if(selection.generatedAccepted?.length) {
    state.aiUsage=recordAiUsage(state.aiUsage,taipeiDate(),selection.generatedAccepted.length);
    mergeAcceptedGeneratedQuestions(selection.generatedAccepted);
  }
  const evidence={
    reviewQuestionId:reviewItem.questionId,
    evidenceKind:selection.evidenceKind,
    fingerprint:selection.question.fingerprint
  };
  return startSession([selection.question],{
    title:'單題複習・同能力驗證',
    kind:'review',
    durationMinutes:10,
    reviewItemIds:[reviewItem.questionId],
    reviewEvidenceByQuestionId:{[selection.question.id]:evidence}
  });
}

async function startRevengeSession() {
  const entries=reviewEntries().filter(item=>item.available&&!item.resolved);
  if (!entries.length) { showToast('目前沒有可作答的錯題。'); return null; }

  const allAnchors=entries.every(item=>(item.originalReviewCount??0)===0&&(item.reviewStage??'anchor')==='anchor');
  if(allAnchors){
    const questions=entries.map(item=>registry.getById(item.questionId)).filter(Boolean);
    const evidenceByQuestionId=Object.fromEntries(questions.map(question=>[
      question.id,
      {
        reviewQuestionId:question.id,
        evidenceKind:'anchor',
        fingerprint:question.fingerprint
      }
    ]));
    return startSession(questions,{
      title:`錯題復仇・${questions.length} 題`,
      kind:'review',
      durationMinutes:Math.min(180,Math.max(10,questions.length*10)),
      reviewItemIds:entries.map(item=>item.questionId),
      reviewEvidenceByQuestionId:evidenceByQuestionId
    });
  }

  const selection=await provider.getReviewSession(entries,reviewProviderContext());
  if(selection.generatedAccepted?.length) {
    state.aiUsage=recordAiUsage(state.aiUsage,taipeiDate(),selection.generatedAccepted.length);
    mergeAcceptedGeneratedQuestions(selection.generatedAccepted);
  }
  if (!selection.questions.length) {
    showToast(selection.warnings?.[0]??'目前沒有足夠的新題可進行錯題複習。');
    return null;
  }
  if(selection.skippedReviewIds?.length) {
    showToast(`本次先練 ${selection.questions.length} 題；另有 ${selection.skippedReviewIds.length} 個弱點等待新題。`);
  }
  return startSession(selection.questions,{
    title:`錯題復仇・${selection.questions.length} 題`,
    kind:'review',
    durationMinutes:Math.min(180,Math.max(10,selection.questions.length*10)),
    reviewItemIds:entries.map(item=>item.questionId),
    reviewEvidenceByQuestionId:selection.evidenceByQuestionId
  });
}

function completeExam() {
  const session=state.activeExam;
  if (!session || session.status !== 'active') return;
  const result = {...finishSession(session,sessionQuestions(session),Date.now()),notes:{...session.notes},sessionId:session.id};
  state.activeExam=null;
  ensureDailyQuest();
  for (const item of result.items) {
    const question = questionMap.get(item.id);
    if (!question) continue;
    if (question.source!=='official') state.skillStats = updateSkillStats(state.skillStats, question, item.correct);
    if (item.choice!==undefined) {
      const adaptive = recordAdaptiveAttempt(state.adaptiveSkills, state.answerHistory, question, {
        correct: item.correct,
        selectedChoice: item.choice,
        hinted: Boolean(item.hinted),
        uncertain: Boolean(item.uncertain),
        errorReason: !item.correct ? (question.errorTags?.[item.choice] ?? null) : null,
        sourceKind: session.kind === 'review' ? 'review' : session.kind === 'diagnostic' ? 'mock' : question.source === 'official' ? 'official' : 'practice',
        date: taipeiDate()
      });
      state.adaptiveSkills = adaptive.skills;
      state.answerHistory = adaptive.history;
      state.adaptiveSubjectWeights = calculateSubjectWeights(state.adaptiveSkills, state.adaptiveSubjectWeights, currentDiagnostic());
      state.dailyQuest = updateDailyQuest(state.dailyQuest, { type: 'answered', subject: question.subject, correct: item.correct }, taipeiDate());
    }
    if (session.kind==='review') {
      const evidence=session.reviewEvidenceByQuestionId?.[item.id];
      if(evidence&&item.choice!==undefined) {
        const reviewIndex=state.wrongQuestions.findIndex(entry=>entry.questionId===evidence.reviewQuestionId);
        if(reviewIndex>=0) {
          const updated=recordReviewEvidence(state.wrongQuestions[reviewIndex],{
            question,
            correct:item.correct,
            uncertain:Boolean(item.uncertain||item.hinted),
            date:taipeiDate(),
            evidenceKind:evidence.evidenceKind
          });
          state.wrongQuestions=[
            ...state.wrongQuestions.slice(0,reviewIndex),
            updated,
            ...state.wrongQuestions.slice(reviewIndex+1)
          ];
        }
      } else if(!evidence) {
        const alreadyTracked=state.wrongQuestions.some(entry=>entry.questionId===item.id);
        if(alreadyTracked) {
          state.wrongQuestions=item.correct&&(item.uncertain||item.hinted)
            ? recordUncertain(state.wrongQuestions,item.id,taipeiDate())
            : reviewWrong(state.wrongQuestions,item.id,item.correct,taipeiDate());
        } else if(item.choice!==undefined&&!item.correct) {
          state.wrongQuestions=recordWrong(state.wrongQuestions,item.id,taipeiDate());
        } else if(item.choice!==undefined&&(item.uncertain||item.hinted)) {
          state.wrongQuestions=recordUncertain(state.wrongQuestions,item.id,taipeiDate());
        }
      }
      if(item.choice!==undefined)state.dailyQuest=updateDailyQuest(state.dailyQuest,{type:'revenge'},taipeiDate());
    } else if (item.choice!==undefined && !item.correct) state.wrongQuestions = recordWrong(state.wrongQuestions, item.id, taipeiDate());
    else if (item.uncertain||item.hinted) state.wrongQuestions=recordUncertain(state.wrongQuestions,item.id,taipeiDate());
  }
  if (result.items.filter(item=>item.choice!==undefined).length>=Math.min(5,result.total) && result.total>0) state.dailyQuest = updateDailyQuest(state.dailyQuest, {type:'round'}, taipeiDate());
  state.player.totalAnswered += result.items.filter(i=>i.choice!==undefined).length;
  const answeredWrong=result.items.filter(item=>item.choice!==undefined&&!item.correct).length;
  state.player = rewardPlayer(state.player, { exp: result.correct * 20 + answeredWrong * 5, coins: result.correct * 5 });
  state.examAttemptCounts ??= {};
  const attemptKey=session.paperId??session.title;
  if(session.kind!=='review') state.examAttemptCounts[attemptKey]=(state.examAttemptCounts[attemptKey]??0)+1;
  state.attempts = [...state.attempts, { title:session.title, subject:paperFor(session)?.subject??'all',kind:session.kind,paperId:session.paperId,attemptNumber:session.attemptNumber,hintCount:result.items.filter(i=>i.hinted).length, accuracy: result.accuracy, at: new Date().toISOString() }].slice(-50);
  if(session.repairTask){
    state.repairPlan=recordRepairProgress(state.repairPlan,session.repairTask,
      result.items.filter(item=>item.choice!==undefined).length);
  }
  state.lastExamResult = result;
  state.examReports = [...state.examReports,result].slice(-10);
  if(session.kind==='diagnostic') {
    const baseline=buildDiagnosticBaseline(result,questionMap,taipeiDate());
    state.diagnosticBaselines=[...(state.diagnosticBaselines??[]),baseline].slice(-10);
  }
  save();
  window.location.hash = '#/exam-results';
  renderRoute();
}

async function startAiRemediation(result=state.lastExamResult) {
  const items=(result?.items??[]).filter(item=>item.choice!==undefined&&(!item.correct||item.uncertain||item.hinted));
  const sourceQuestions=items.map(item=>questionMap.get(item.id)).filter(Boolean);
  if(!sourceQuestions.length) {
    showToast('這份報告目前沒有需要 AI 驗收的題目。');
    return;
  }

  const ranked=sourceQuestions
    .map(question=>({question,profile:state.adaptiveSkills?.[skillIdentity(question).key]}))
    .filter(item=>item.profile)
    .sort((a,b)=>(b.profile.priorityScore??0)-(a.profile.priorityScore??0));
  const target=ranked[0];
  if(!target) {
    showToast('弱點資料尚未建立，先完成一回短練習後再試。');
    return;
  }

  const {question:sourceQuestion,profile}=target;
  const wanted=profile.diagnosticRequired?4:(profile.priorityScore>=70?3:2);
  const allowed=aiAllowance(state.aiUsage,taipeiDate(),wanted);
  const count=Math.max(1,allowed||Math.min(wanted,3));
  const recentIds=recentQuestionIds(state.answerHistory??[],30);
  const recentFingerprints=recentQuestionFingerprints(state.answerHistory??[],questionMap,30);
  const localPool=registry.query({subject:profile.subject,variantEligible:true})
    .filter(question=>question.sourceKind==='local-core'||question.sourceKind==='local-pack')
    .filter(question=>!sourceQuestions.some(source=>source.id===question.id))
    .filter(question=>!recentIds.has(question.id)&&!recentFingerprints.has(question.fingerprint));
  const sameSkill=localPool.filter(question=>skillIdentity(question).key===profile.key);
  const sameSubject=localPool.filter(question=>skillIdentity(question).key!==profile.key);
  const fallback=[...sameSkill,...sameSubject];

  showToast(`正在建立 ${profile.competency} 的 AI 弱點驗收…`);
  const generatedRaw=AI_SERVICE_URL&&allowed>0
    ? await requestAiQuestions({
        endpoint:AI_SERVICE_URL,
        brief:generationBrief(profile,sourceQuestion),
        sourceQuestion,
        avoidQuestions:aiAvoidExamples(),
        count:allowed
      })
    : null;
  const qa=provider.registerGeneratedQuestions(generatedRaw??[],{
    target:{subject:profile.subject,competency:profile.competency,skillKey:profile.key},
    references:sourceQuestions,
    excludeFingerprints:recentFingerprints,
    generatedAt:new Date().toISOString()
  });
  const generated=qa.accepted.filter(isAnswerableQuestion);

  if(generated.length) {
    state.aiUsage=recordAiUsage(state.aiUsage,taipeiDate(),generated.length);
    mergeAcceptedGeneratedQuestions(generated);
  }

  const sessionPool=mergeAiWithFallback(generated,fallback,count);
  if(!sessionPool.length) {
    showToast('目前找不到可用的弱點驗收題，請稍後再試。');
    return;
  }

  save();
  if(!generated?.length) showToast('AI 暫時不可用，已改用本地同能力題驗收。');
  startSession(sessionPool,{
    title:`${generated.length?'AI':'本地'} 弱點驗收・${profile.competency}`,
    kind:'review',
    durationMinutes:Math.max(10,count*4)
  });
}

async function startDiagnostic() {
  const localQuestions=pickDiagnosticQuestions(bank.all().filter(q=>q.examAligned),25);
  if(localQuestions.length<25) {
    showToast('目前題庫不足 25 題診斷題，請稍後再試。');
    return;
  }

  const today=taipeiDate();
  state=applyResetMode(state,'adaptive',today);
  state.currentCycleStartedOn=state.currentCycleStartedOn??today;
  const available=Math.min(5,aiAllowance(state.aiUsage,today,5));
  let questions=[...localQuestions];

  if(AI_SERVICE_URL&&available>0) {
    const subjectOrder=['english','science','math','social','chinese'].slice(0,available);
    showToast(`正在建立 AI＋本地混合診斷（AI 最多 ${subjectOrder.length} 題）…`);
    const generatedGroups=await Promise.all(subjectOrder.map(async subject=>{
      const sourceQuestion=localQuestions.find(question=>question.subject===subject);
      if(!sourceQuestion)return [];
      const profile={
        ...defaultSkillProfile(sourceQuestion),
        mastery:60,
        priorityScore:Math.min(90,50+(PERSONAL_DIAGNOSTIC.subjectWeights?.[subject]??10)),
        consecutiveWrong:0,
        diagnosticRequired:false
      };
      return await requestAiQuestions({
        endpoint:AI_SERVICE_URL,
        brief:generationBrief(profile,sourceQuestion),
        sourceQuestion,
        avoidQuestions:aiAvoidExamples(),
        count:1
      })??[];
    }));
    const accepted=[];
    for(const raw of generatedGroups.flat()){
      if(!isAnswerableQuestion(raw))continue;
      const sourceQuestion=localQuestions.find(question=>question.subject===raw.subject);
      if(!sourceQuestion)continue;
      const identity=skillIdentity(sourceQuestion);
      const qa=provider.registerGeneratedQuestions([raw],{
        target:{subject:identity.subject,competency:identity.competency,skillKey:identity.key},
        references:[sourceQuestion],
        excludeFingerprints:recentQuestionFingerprints(state.answerHistory??[],questionMap,30),
        generatedAt:new Date().toISOString()
      });
      accepted.push(...qa.accepted);
    }
    if(accepted.length) {
      state.aiUsage=recordAiUsage(state.aiUsage,today,accepted.length);
      mergeAcceptedGeneratedQuestions(accepted);
      for(const question of accepted) {
        const index=questions.findIndex(item=>item.subject===question.subject);
        if(index>=0)questions[index]=question;
      }
      showToast(`重新診斷：AI ${accepted.length} 題＋本地 ${25-accepted.length} 題。`);
    } else {
      showToast('AI 診斷題未通過品質檢查或暫時不可用，改用完整本地 25 題。');
    }
  } else if(available===0) {
    showToast('今日 AI 題目額度已用完，重新診斷改用本地 25 題。');
  }

  save();
  startSession(questions,{
    title:'五科 25 題重新診斷・AI＋本地',
    kind:'diagnostic',
    durationMinutes:50
  });
}

function startSession(questions,options) {
  if (state.activeExam&&!window.confirm('已有尚未交卷的測驗。確定放棄它並開始新的練習嗎？')) return null;
  const sessionQuestions=options.kind==='official-writing'
    ? [...(questions??[])]
    : (questions??[]).filter(isAnswerableQuestion);
  if(options.kind!=='official-writing'&&sessionQuestions.length!==(questions??[]).length) {
    showToast('部分題目資料不完整，已自動略過，其他題目仍可正常作答。');
  }
  if(options.kind!=='official-writing'&&!sessionQuestions.length) {
    showToast('目前沒有可正常作答的題目，請重新選擇練習。');
    return null;
  }
  state.activeExam=createSession(sessionQuestions,{...options,choiceOrderVersion:2,attemptNumber:1+(state.examAttemptCounts?.[options.paperId??options.title]??0)});
  if(options.reviewItemIds)state.activeExam.reviewItemIds=[...options.reviewItemIds];
  if(options.reviewEvidenceByQuestionId)state.activeExam.reviewEvidenceByQuestionId={...options.reviewEvidenceByQuestionId};
  if(options.repairTask)state.activeExam.repairTask={...options.repairTask};
  if(options.paperId) {
    state.activeExam.paperMode=options.paperMode==='whole'?'whole':'question';
    state.activeExam.paperPage=1;
  }
  const started=state.activeExam;
  save(); window.location.hash='#/exam'; renderRoute();
  return started;
}

function guardSession() {
  if(!state.activeExam) return false;
  if(remainingSeconds(state.activeExam,Date.now())===0) { completeExam(); showToast('時間到，已自動交卷。'); return false; }
  return true;
}

function updateExamClock() {
  if(!state.activeExam) return;
  if(!guardSession()) return;
  const timer=document.querySelector('[data-exam-timer]');
  if(timer) timer.textContent=`⏱ ${clock(remainingSeconds(state.activeExam,Date.now()))}`;
}


async function generateAiForActivePractice({
  sessionId,
  profile,
  sourceQuestion,
  count,
  targetCount=10
}) {
  if(!AI_SERVICE_URL||!profile||!sourceQuestion||count<=0)return;
  const raw=await requestAiQuestions({
    endpoint:AI_SERVICE_URL,
    brief:generationBrief(profile,sourceQuestion),
    sourceQuestion,
    avoidQuestions:aiAvoidExamples(),
    count
  });
  if(!raw?.length)return;

  const session=state.activeExam?.id===sessionId?state.activeExam:null;
  const references=[
    sourceQuestion,
    ...(session?sessionQuestions(session):[])
  ].filter(Boolean);
  const qa=provider.registerGeneratedQuestions(raw,{
    target:{subject:profile.subject,competency:profile.competency,skillKey:profile.key},
    references,
    excludeFingerprints:recentQuestionFingerprints(state.answerHistory??[],questionMap,30),
    generatedAt:new Date().toISOString()
  });
  const accepted=qa.accepted.filter(isAnswerableQuestion);
  if(!accepted.length) {
    showToast('AI 題目未通過品質或重複檢查，已略過；目前練習不受影響。');
    return;
  }

  state.aiUsage=recordAiUsage(state.aiUsage,taipeiDate(),accepted.length);
  mergeAcceptedGeneratedQuestions(accepted);

  let injected=0;
  const active=state.activeExam;
  if(active?.id===sessionId&&active.status==='active'&&active.kind==='practice') {
    const usedIds=new Set(active.questionIds);
    for(const question of accepted) {
      if(active.questionIds.length>=targetCount)break;
      if(usedIds.has(question.id))continue;
      active.questionIds.push(question.id);
      usedIds.add(question.id);
      injected+=1;
    }
  }
  save();
  if(injected>0)showToast(`AI 已在背景補入 ${injected} 題通過檢查的弱點變形題。`);
}

function placementPracticeSelection(subject,count=10,shuffle=true){
  if(!SUBJECTS[subject])return [];
  const wanted=Math.max(1,Math.min(15,Math.round(Number(count)||10)));
  state.adaptiveSkills=refreshPriorities(state.adaptiveSkills,taipeiDate());
  state.adaptiveSubjectWeights=calculateSubjectWeights(
    state.adaptiveSkills,
    state.adaptiveSubjectWeights,
    currentDiagnostic()
  );
  const result=provider.getPracticeSet(
    {subject,examAligned:true,maxGrade:9},
    practiceProviderContext({count:wanted,shuffle})
  );
  return result.questions;
}

function bestAdaptiveProfileForSubject(subject){
  return Object.values(refreshPriorities(state.adaptiveSkills??{},taipeiDate()))
    .filter(item=>item?.subject===subject)
    .sort((a,b)=>(b.priorityScore??0)-(a.priorityScore??0)||(a.mastery??60)-(b.mastery??60))[0]??null;
}

function startPlacementPractice(subject,count=10){
  if(!SUBJECTS[subject]){showToast('找不到這個科目的補強題。');return null;}
  const pool=placementPracticeSelection(subject,count,true);
  if(!pool.length){showToast('這個科目目前沒有可用的會考導向題。');return null;}

  const sessionPool=pool;
  let background=null;
  let aiPlanned=false;
  const profile=bestAdaptiveProfileForSubject(subject);
  const targetCount=Math.max(1,Math.min(15,Math.round(Number(count)||10)));
  const shortage=Math.max(0,targetCount-pool.length);
  if(shortage>0&&AI_SERVICE_URL&&profile&&(profile.priorityScore??0)>=50){
    const sourceQuestion=pool.find(question=>skillIdentity(question).key===profile.key)??pool[0];
    const wanted=profile.diagnosticRequired?3:(profile.priorityScore>=70?2:1);
    const allowance=aiAllowance(state.aiUsage,taipeiDate(),Math.min(shortage,wanted));
    if(allowance>0){
      aiPlanned=true;
      background={profile,sourceQuestion,count:allowance,targetCount};
    }
  }

  const room=currentMockWarRoom();
  const placement=buildPlacementModel({
    profile:state.admissionProfile,
    latestMock:room.latest,
    adaptiveWeights:state.adaptiveSubjectWeights??room.studyWeights,
    adaptiveSkills:state.adaptiveSkills,
    today:taipeiDate()
  });
  const targetName=placement.target?.school?.name??'目標高中';
  const started=startSession(sessionPool,{
    title:`${targetName}目標・${SUBJECTS[subject].name}補強${aiPlanned?'＋AI弱點':''}`,
    kind:'practice',
    durationMinutes:Math.max(15,Math.min(35,Math.round(sessionPool.length*2.2)))
  });
  if(started&&background){
    showToast(`已開始 ${SUBJECTS[subject].name}補強；AI 正在背景準備 ${background.profile.competency} 變形題。`);
    void generateAiForActivePractice({
      sessionId:started.id,
      profile:background.profile,
      sourceQuestion:background.sourceQuestion,
      count:background.count,
      targetCount:background.targetCount
    });
  }
  return started;
}

function practiceFilters(){
  const subject=document.querySelector('#practice-subject')?.value??'all';
  const grade=Number(document.querySelector('#practice-grade')?.value??9);
  const type=document.querySelector('#practice-type')?.value??'';
  const focus=document.querySelector('#practice-focus')?.value??'aligned';
  const criteria={maxGrade:grade};
  if(subject!=='all')criteria.subject=subject;
  if(type)criteria.questionType=type;
  if(focus==='aplus'){
    criteria.examAligned=true;
    criteria.minDifficulty=4;
  } else if(focus!=='all') {
    criteria.examAligned=focus!=='basic';
  }
  return {subject,grade,type,focus,criteria};
}

function startAplusPractice(subject='all',count=10){
  const validSubject=SUBJECTS[subject]?subject:'all';
  const wanted=Math.max(1,Math.min(15,Math.round(Number(count)||10)));
  state.adaptiveSkills=refreshPriorities(state.adaptiveSkills,taipeiDate());
  state.adaptiveSubjectWeights=calculateSubjectWeights(state.adaptiveSkills,state.adaptiveSubjectWeights,currentDiagnostic());
  const criteria={examAligned:true,maxGrade:9,minDifficulty:4};
  if(validSubject!=='all')criteria.subject=validSubject;
  const result=provider.getPracticeSet(criteria,practiceProviderContext({count:wanted,shuffle:true}));
  if(!result.questions.length){
    showToast('目前沒有符合條件的 A++ 難題。');
    return null;
  }
  const label=validSubject==='all'?'五科':SUBJECTS[validSubject].name;
  return startSession(result.questions,{
    title:`${label}・A++ 決勝難題特訓`,
    kind:'practice',
    durationMinutes:Math.max(15,Math.round(result.questions.length*2.2))
  });
}

function practiceSelection(shuffle=false) {
  const filters=practiceFilters();
  state.adaptiveSkills=refreshPriorities(state.adaptiveSkills,taipeiDate());
  state.adaptiveSubjectWeights=calculateSubjectWeights(state.adaptiveSkills,state.adaptiveSubjectWeights,currentDiagnostic());
  const context=practiceProviderContext({count:10,shuffle});
  const result=provider.getPracticeSet(filters.criteria,context);
  const matchCount=provider.countPracticeCandidates(filters.criteria,{
    ...context,
    recentIds:new Set(),
    recentFingerprints:new Set()
  });
  return {...filters,pool:result.questions,matchCount,warnings:result.warnings};
}

function startRepairPractice(task,date){
  if(!task||task.completed||!SUBJECTS[task.subject])return null;
  const room=currentMockWarRoom();
  if(!room.latest)return null;
  const wanted=Math.max(1,Math.min(15,task.questionTarget-task.answered||task.questionTarget));
  const context=practiceProviderContext({count:wanted,shuffle:true});
  const criteria={subject:task.subject,examAligned:true,maxGrade:9};
  const targeted=task.topic&&task.topicAvailable
    ?provider.getPracticeSet({...criteria,topic:task.topic},context).questions:[];
  const filled=targeted.length<wanted
    ?provider.getPracticeSet(criteria,{
      ...context,count:wanted-targeted.length,
      excludeIds:new Set(targeted.map(question=>question.id)),
      excludeFingerprints:new Set(targeted.map(question=>question.fingerprint).filter(Boolean))
    }).questions:[];
  const pool=[...targeted,...filled];
  if(!pool.length){showToast('這項任務目前沒有可用題目，請先練習其他科目。');return null;}
  if(task.topic&&targeted.length<wanted)showToast(targeted.length
    ?`此主題可用 ${targeted.length} 題，不足部分補同科題。`
    :'題庫暫無這個主題，改用同科會考導向題。');
  return startSession(pool,{
    title:`${SUBJECTS[task.subject].name}・${task.topic&&targeted.length?task.topic+'・':''}七天補強`,
    kind:'practice',durationMinutes:Math.max(10,Math.round(pool.length*2)),
    repairTask:{mockId:room.latest.id,date,subject:task.subject,topic:task.topic??null,questionTarget:task.questionTarget}
  });
}

function startTodayPractice(){
  const task=todayRepairTask();
  if(task)return startRepairPractice(task,taipeiDate());
  const pool=provider.getPracticeSet({examAligned:true,maxGrade:9},practiceProviderContext({count:10,shuffle:true})).questions;
  if(!pool.length){showToast('目前沒有可用的會考導向題。');return null;}
  return startSession(pool,{title:'今日五科會考導向短練習',kind:'practice',durationMinutes:20});
}

function startOfficialRepair(subject){
  if(!SUBJECTS[subject])return;
  const pool=provider.getPracticeSet({subject,examAligned:true,maxGrade:9},practiceProviderContext({count:5,shuffle:true})).questions;
  if(!pool.length){showToast('這個科目目前沒有可用的會考導向題。');return;}
  return startSession(pool,{title:`${SUBJECTS[subject].name}・官方卷考後同科練習`,kind:'practice',durationMinutes:15});
}

app.addEventListener('click', async (event) => {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const action = control.dataset.action;
  if (['tts-full','tts-question','tts-choices','tts-stop'].includes(action)) {
    event.preventDefault();
    if(action==='tts-stop') {
      stopEnglishSpeech();
      return;
    }
    // Use the same question instance that renders the visible option order.
    const run=state.activeRun?.battle;
    const visibleQuestion=window.location.hash==='#/exam'
      ?sessionQuestions(state.activeExam)[state.activeExam.index]
      :/^#\/(?:battle|boss)\//.test(window.location.hash)&&run
        ?run.questions[Math.min(run.index,run.questions.length-1)]
        :null;
    const q=visibleQuestion?.id===control.dataset.id?visibleQuestion:null;
    if(!q||q.subject!=='english') {
      showToast('這題目前沒有可朗讀的英文文字。');
      return;
    }
    const mode=action==='tts-question'?'question':action==='tts-choices'?'choices':'full';
    const result=speakEnglish(buildEnglishSpeechText(q,mode),{
      rate:getEnglishSpeechRate(),
      preferredVoice:getEnglishVoicePreference()
    });
    if(!result.ok) {
      showToast(result.reason==='unsupported'
        ? '這個瀏覽器目前不支援英文朗讀，請改用 Chrome、Edge 或 Safari。'
        : '這一段目前沒有可朗讀的內容。');
    }
    return;
  }
  if (action === 'answer') handleBattleAnswer(Number(control.dataset.choice));
  if (action === 'next') {
    const battle = state.activeRun?.battle;
    feedback = null;
    if (battle && (battle.index >= battle.questions.length || battle.playerHp === 0)) settleBattle();
    else renderRoute();
  }
  if (action === 'start-revenge') { await startRevenge(control.dataset.id); return; }
  if (action === 'start-revenge-session') { await startRevengeSession(); return; }
  if (action === 'start-ai-remediation') {
    if(aiRemediationInFlight) {
      showToast('AI 弱點驗收正在準備中，請稍候。');
      return;
    }
    aiRemediationInFlight=true;
    const originalLabel=control.textContent;
    control.disabled=true;
    control.textContent='正在準備 AI 驗收…';
    try {
      await startAiRemediation();
    } finally {
      aiRemediationInFlight=false;
      if(control.isConnected) {
        control.disabled=false;
        control.textContent=originalLabel;
      }
    }
    return;
  }
  if (action === 'save-mock-exam') {
    const grades=Object.fromEntries(['chinese','english','math','science','social'].map(subject=>[
      subject,
      document.querySelector(`[data-mock-grade="${subject}"]`)?.value
    ]));
    const errors=normalizeMockErrorImport(Object.fromEntries(['chinese','english','math','science','social'].map(subject=>[
      subject,
      {
        wrong:Number(document.querySelector(`[data-mock-wrong="${subject}"]`)?.value||0),
        topics:String(document.querySelector(`[data-mock-topics="${subject}"]`)?.value||'')
          .split(/[,，、]/).map(value=>value.trim()).filter(Boolean)
      }
    ])));
    const recordId=String(document.querySelector('#mock-record-id')?.value||'').trim();
    const record=normalizeMockExamRecord({
      id:recordId||undefined,
      date:document.querySelector('#mock-date')?.value||taipeiDate(),
      title:document.querySelector('#mock-title')?.value||'模擬考',
      grades,
      errors
    });
    if(!record){showToast('模考資料不完整，請確認日期與五科等級。');return;}
    const existing=state.mockExamRecords??[];
    const updated=recordId
      ? existing.filter(item=>item.id!==recordId).concat(record)
      : existing.concat(record);
    state.mockExamRecords=updated
      .sort((a,b)=>a.date.localeCompare(b.date))
      .slice(-20);
    ensureRepairPlan();
    state.adaptiveSubjectWeights=calculateSubjectWeights(
      state.adaptiveSkills,
      null,
      currentDiagnostic()
    );
    save();renderRoute(false);showToast(recordId?'模考資料已更新，後續出題權重已重新計算。':'模考已加入戰情中心，後續出題權重已更新。');
  }
  if (action === 'new-mock-exam') {
    const id=document.querySelector('#mock-record-id');if(id)id.value='';
    const date=document.querySelector('#mock-date');if(date)date.value=taipeiDate();
    const title=document.querySelector('#mock-title');if(title)title.value='';
    for(const subject of ['chinese','english','math','science','social']) {
      const grade=document.querySelector(`[data-mock-grade="${subject}"]`);if(grade)grade.value='';
      const wrong=document.querySelector(`[data-mock-wrong="${subject}"]`);if(wrong)wrong.value='0';
      const topics=document.querySelector(`[data-mock-topics="${subject}"]`);if(topics)topics.value='';
    }
    control.textContent='新增另一筆模考';
    const saveButton=document.querySelector('[data-action="save-mock-exam"]');
    if(saveButton)saveButton.textContent='儲存這次模考';
    showToast('已開啟新模考表單，請重新選擇五科等級。');
  }
  if (action === 'placement-use-latest') {
    state.admissionProfile={
      ...(state.admissionProfile??{}),
      source:'latest-mock',
      grades:{}
    };
    save();renderRoute(false);showToast('已重新帶入最新模考成績。');
  }
  if (action === 'start-placement-practice') {
    const subject=String(control.dataset.subject||'');
    const count=Math.max(1,Math.min(15,Number(control.dataset.count)||10));
    startPlacementPractice(subject,count);
  }
  if (action === 'start-aplus-practice') {
    startAplusPractice(String(control.dataset.subject||'all'),10);
  }
  if (action === 'clear-notes-search') {
    notesSearchQuery='';
    renderRoute(false);
  }
  if (action === 'print-set-subject') {
    printState.subject = normalizePrintSubject(control.dataset.subject);
    ensurePrintPaper(true);
    renderRoute(false);
    return;
  }
  if (action === 'print-set-count') {
    printState.count = normalizePrintCount(control.dataset.count);
    ensurePrintPaper(true);
    renderRoute(false);
    return;
  }
  if (action === 'print-reshuffle') {
    const paper = ensurePrintPaper(true, { excludePrevious: true });
    renderRoute(false);
    showToast(`已換一組（排除上一組），共 ${paper.count} 題（卷號 ${paper.paperCode}）。`);
    return;
  }
  if (action === 'print-preview-mode') {
    printState.previewMode = control.dataset.mode === 'answer' ? 'answer' : 'exam';
    renderRoute(false);
    const details = app.querySelector('.print-preview-disclosure');
    if (details) details.open = true;
    return;
  }
  if (action === 'print-exam-sheet') {
    triggerPrintSheet('exam');
    return;
  }
  if (action === 'print-answer-sheet') {
    triggerPrintSheet('answer');
    return;
  }
  if (action === 'start-official-repair') {
    startOfficialRepair(control.dataset.subject);
  }
  if (action === 'delete-mock-exam') {
    const id=String(control.dataset.id||'').trim();
    const record=(state.mockExamRecords??[]).find(item=>item.id===id);
    if(!record)return;
    if(!window.confirm(`確定刪除「${record.title}・${record.date}」這筆模考紀錄嗎？`))return;
    state.mockExamRecords=(state.mockExamRecords??[]).filter(item=>item.id!==id);
    ensureRepairPlan();
    state.adaptiveSubjectWeights=calculateSubjectWeights(
      state.adaptiveSkills,
      null,
      currentDiagnostic()
    );
    save();
    renderRoute(false);
    showToast('指定的模考紀錄已刪除，戰情權重已重新計算。');
  }
  if (action === 'claim-chest') {
    const claimed = claimDailyChest(state.dailyQuest, taipeiDate());
    state.dailyQuest = claimed.quest;
    state.player = rewardPlayer(state.player, claimed.reward);
    save(); renderRoute(); showToast('寶箱開啟：+150 EXP、+100 金幣！');
  }
  if (action === 'reset-adaptive' && window.confirm('只重置 AI／自適應記憶？歷屆成績、錯題與玩家進度會保留。')) {
    state=applyResetMode(state,'adaptive',taipeiDate()); rebuildQuestionRuntime(); save(); renderRoute(); showToast('AI／自適應記憶已重新開始。');
  }
  if (action === 'start-new-cycle' && window.confirm('建立新的學習週期？目前弱點與錯題會封存，歷屆報告與玩家進度保留。')) {
    state=applyResetMode(state,'new-cycle',taipeiDate()); rebuildQuestionRuntime(); save(); renderRoute(); showToast('新的學習週期已建立。');
  }
  if (action === 'start-diagnostic') await startDiagnostic();
  if (action === 'start-today-practice') startTodayPractice();
  if (action === 'start-repair-task') {
    const dayIndex=Number(control.dataset.day),taskIndex=Number(control.dataset.task);
    const day=currentRepairPlan()[dayIndex],task=day?.tasks?.[taskIndex];
    if(task)startRepairPractice(task,day.date);
  }
  if (action === 'restart-repair-plan') {
    const mockId=currentMockWarRoom().latest?.id;
    if(mockId&&window.confirm('重新安排會清除目前七天計畫的進度。確定重新開始嗎？')){
      state.repairPlan={mockId,startedOn:taipeiDate(),progress:{}};save();renderRoute(false);
    }
  }
  if (action === 'export-backup') {
    const backup=store.exportBackup();
    const blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;
    link.download=`jhsee-backup-${taipeiDate()}.json`;
    document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
    showToast('學習資料備份已下載。');
  }
  if (action === 'import-backup') document.querySelector('#backup-file-input')?.click();
  if (action === 'reset-progress' && window.confirm('確定完整重設全部學習進度嗎？此動作無法復原。')) {
    state = store.reset(); rebuildQuestionRuntime(); ensureDailyQuest(); renderRoute(); showToast('全部進度已重設。');
  }
  if(action==='start-paper') {
    const paper=OFFICIAL_PAPERS.find(p=>p.id===control.dataset.id);
    if(paper) startSession(getOfficialQuestions(paper),{title:paper.title,kind:paper.section==='writing'?'official-writing':'official',paperId:paper.id,durationMinutes:paper.durationMinutes,paperMode:document.querySelector('input[name="paper-mode"]:checked')?.value});
  }
  if(action==='paper-zoom') {
    const reader=control.closest('.official-question-material,.whole-paper-reader');
    const zoomed=reader?.classList.toggle('zoomed');
    control.setAttribute('aria-pressed',String(Boolean(zoomed)));
    control.textContent=zoomed?'縮回頁寬':'放大閱讀';return;
  }
  if(action==='paper-mode') {
    if(!guardSession())return;
    const s=state.activeExam,layout=officialLayout(paperFor(s));if(!layout)return;
    s.paperMode=control.dataset.mode==='whole'?'whole':'question';
    if(s.paperMode==='whole')s.paperPage=layout.questions[sessionQuestions(s)[s.index]?.number-1]?.region.page??layout.manual[0]?.page??1;
    save();renderRoute(false);
  }
  if(action==='paper-page-prev'||action==='paper-page-next') {
    changePaperPage((state.activeExam?.paperPage??1)+(action==='paper-page-next'?1:-1));
  }
  if(action==='start-practice') {
    const {subject,grade,type,focus,pool,warnings}=practiceSelection(true);
    save();
    if(!pool.length) {showToast('這個範圍目前沒有題目，請調整科目或題型。'); return;}

    let aiPlanned=false;
    let background=null;
    const shortage=Math.max(0,10-pool.length);
    const dashboard=adaptiveDashboard(state.adaptiveSkills,state.adaptiveSubjectWeights,taipeiDate());
    const profile=dashboard.topSkills.find((item)=>subject==='all'||item.subject===subject);

    if(shortage>0&&AI_SERVICE_URL&&profile&&(profile.priorityScore??0)>=50) {
      const sourceQuestion=pool.find((question)=>skillIdentity(question).key===profile.key)??pool[0];
      const wantedBase=profile.diagnosticRequired?4:(profile.priorityScore>=70?3:2);
      const count=aiAllowance(state.aiUsage,taipeiDate(),Math.min(shortage,wantedBase));
      if(count>0) {
        aiPlanned=true;
        background={profile,sourceQuestion,count,targetCount:10};
      } else {
        showToast('這個範圍本地新題不足，且今日 AI 題目額度已用完。');
      }
    } else if(warnings?.length) {
      showToast(warnings[0]);
    }

    const focusLabel=focus==='aplus'?'A++ 決勝難題':focus==='basic'?'基礎補強':focus==='all'?'全部原創':'會考導向';
    const started=startSession(pool,{
      title:`${subject==='all'?'五科':SUBJECTS[subject].name}・${grade===7?'國一':grade===8?'國一至國二':'全範圍'}${type?`・${type}`:''}・${focusLabel}${aiPlanned?'＋AI弱點':''}練習`,
      kind:'practice',
      durationMinutes:20
    });
    if(started&&background) {
      showToast(`已立即開始；AI 正在背景補 ${background.profile.competency} 新題。`);
      void generateAiForActivePractice({
        sessionId:started.id,
        profile:background.profile,
        sourceQuestion:background.sourceQuestion,
        count:background.count,
        targetCount:background.targetCount
      });
    }
  }
  if (action === 'exam-answer') {
    if(!guardSession()) return;
    const s=state.activeExam;
    const questionId=s.questionIds?.[s.index];
    const question=questionMap.get(questionId);
    const choice=Number(control.dataset.choice);
    if(!question||!isAnswerableQuestion(question)) {
      showToast('這題資料不完整，暫時無法作答；請跳到下一題。');
      return;
    }
    const next=answerSession(s,sessionQuestions(s),questionId,choice,Date.now());
    if(next===s||next.answers?.[questionId]!==choice) {
      showToast('這次答案沒有成功記錄，請再點一次或重新整理頁面。');
      return;
    }
    state.activeExam=next;
    save(); renderRoute(false);
  }
  if(action==='exam-uncertain'||action==='practice-hint') {
    if(!guardSession()) return;
    const s=state.activeExam,q=sessionQuestions(s)[s.index]; if(!q)return;
    if(action==='exam-uncertain') s.uncertain[q.id]=!s.uncertain[q.id];
    else if(!paperFor(s)&&s.kind!=='quick-exam') s.hinted[q.id]=1;
    save(); renderRoute(false);
  }
  if (['exam-prev','exam-next','exam-go'].includes(action)) {
    if(!guardSession())return;
    const s=state.activeExam;
    const next=action==='exam-go'?Number(control.dataset.index):s.index+(action==='exam-next'?1:-1);
    s.index=Math.max(0,Math.min(s.questionIds.length-1,next)); save(); renderRoute();
  }
  if (action === 'submit-exam') {
    if(!guardSession())return;
    window.location.hash='#/exam-check'; renderRoute();
  }
  if (action === 'return-exam' || action === 'check-question') {
    if(!guardSession())return;
    if(action==='check-question') {
      const index=Number(control.dataset.index);
      if(!Number.isInteger(index)||index<0||index>=state.activeExam.questionIds.length)return;
      state.activeExam.index=index; save();
    }
    window.location.hash='#/exam'; renderRoute();
  }
  if (action === 'confirm-submit-exam') {
    if(!guardSession()||window.location.hash!=='#/exam-check'||control.dataset.sessionId!==state.activeExam.id)return;
    control.disabled=true;
    completeExam();
  }
});

function changePaperPage(page) {
  if(!guardSession())return;
  const s=state.activeExam,layout=officialLayout(paperFor(s));
  if(!layout||!Number.isInteger(page))return;
  s.paperPage=Math.max(1,Math.min(layout.pages.length,page));save();renderRoute(false);
}

app.addEventListener('toggle',(event)=>{
  const details=event.target;
  if(!details.matches('.report-original')||!details.open)return;
  const slot=details.querySelector('[data-original-slot]');if(!slot||slot.childElementCount)return;
  const paper=OFFICIAL_PAPERS.find(p=>p.id===details.dataset.originalPaper);
  const question=getOfficialQuestions(paper).find(q=>q.number===Number(details.dataset.originalNumber));
  if(question)slot.innerHTML=renderOfficialQuestion(paper,question);
},true);

app.addEventListener('input',(event)=>{
  if(event.target.id==='notes-search') {
    notesSearchQuery=event.target.value;
    const pos=event.target.selectionStart??notesSearchQuery.length;
    renderRoute(false);
    const input=app.querySelector('#notes-search');
    if(input){
      input.focus({preventScroll:true});
      try{input.setSelectionRange(pos,pos);}catch{}
    }
    return;
  }
  const id=event.target.dataset.examNote;
  if(id&&guardSession()) {state.activeExam.notes[id]=event.target.value.slice(0,20000);save();}
});
app.addEventListener('change',async(event)=>{
  if(event.target.matches('[data-placement-grade],#placement-writing,#placement-gender,#placement-target,#placement-preference-points,#placement-balanced-points,#placement-service-points')) {
    const current=state.admissionProfile??{source:'latest-mock',grades:{},writing:4,gender:'male',targetSchoolId:'hsnu-m',preferencePoints:null,balancedPoints:null,servicePoints:null};
    const latestGrades=currentMockWarRoom().latest?.grades??{};
    const grades=current.source==='latest-mock'
      ? {...latestGrades,...(current.grades??{})}
      : {...(current.grades??{})};
    if(event.target.matches('[data-placement-grade]')) {
      grades[event.target.dataset.placementGrade]=event.target.value;
    }
    const nullableNumber=(id,fallback)=>{
      if(event.target.id!==id)return fallback??null;
      return event.target.value===''?null:Number(event.target.value);
    };
    state.admissionProfile={
      ...current,
      source:event.target.matches('[data-placement-grade]')?'manual':current.source,
      grades,
      writing:event.target.id==='placement-writing'?Number(event.target.value):Number(current.writing??4),
      gender:event.target.id==='placement-gender'?event.target.value:(current.gender??'male'),
      targetSchoolId:event.target.id==='placement-target'?event.target.value:(current.targetSchoolId??'hsnu-m'),
      preferencePoints:nullableNumber('placement-preference-points',current.preferencePoints),
      balancedPoints:nullableNumber('placement-balanced-points',current.balancedPoints),
      servicePoints:nullableNumber('placement-service-points',current.servicePoints)
    };
    save();renderRoute(false);return;
  }

  if(event.target.matches('[data-english-tts-voice]')) {
    const selected=setEnglishVoicePreference(event.target.value);
    stopEnglishSpeech();
    syncEnglishVoiceOptions();
    const voice=englishVoices(globalThis.speechSynthesis?.getVoices?.()??[]).find(item=>voiceKey(item)===selected);
    showToast(voice?`英文朗讀聲音已改為 ${voice.name}。`:'英文朗讀已改為自動推薦聲音。');
    return;
  }
  if(event.target.matches('[data-english-tts-rate]')) {
    const rate=setEnglishSpeechRate(event.target.value);
    stopEnglishSpeech();
    showToast(`英文朗讀速度已設為 ${rate}×。`);
    return;
  }
  if(event.target.matches('#ai-daily-limit')) {
    const limit=Math.max(0,Math.min(50,Number(event.target.value)||0));
    const today=taipeiDate();
    state.aiUsage={
      date:state.aiUsage?.date===today?today:today,
      count:state.aiUsage?.date===today?Math.min(state.aiUsage?.count??0,limit):0,
      limit
    };
    save();renderRoute(false);showToast(`每日 AI 上限已設為 ${limit} 題。`);
    return;
  }
  if(event.target.matches('#backup-file-input')) {
    const file=event.target.files?.[0];
    if(!file)return;
    const text=await file.text();
    if(!window.confirm('確定用這份備份覆蓋目前學習資料嗎？')) {event.target.value='';return;}
    const restored=store.importBackup(text);
    if(!restored.ok){showToast('備份格式不正確，未修改目前資料。');event.target.value='';return;}
    state=restored.state;
    rebuildQuestionRuntime();
    ensureRepairPlan();
    save();
    event.target.value='';
    renderRoute();showToast('學習資料已還原。');
    return;
  }
  if(event.target.matches('[data-paper-page-select]'))changePaperPage(Number(event.target.value));
  if(event.target.matches('#adventure-round-size')){
    state.adventureRoundSize=Number(event.target.value)===5?5:10;
    save();renderRoute(false);return;
  }
  if(['practice-subject','practice-grade','practice-type','practice-focus'].includes(event.target.id)) {
    const selection=practiceSelection();
    const count=selection.matchCount;
    document.querySelector('[data-practice-matches]').textContent=count?`符合條件 ${count} 題・本次 ${selection.pool.length} 題`:'符合條件 0 題，請調整篩選條件。';
    document.querySelector('[data-action="start-practice"]').disabled=count===0;
  }
  const id=event.target.dataset.wrongReason;
  if(id) {state.wrongQuestions=setWrongReason(state.wrongQuestions,id,event.target.value);save();}
});

async function boot() {
  app.innerHTML = '<section class="loading-state"><span>✦</span><h1>正在展開冒險地圖…</h1></section>';
  try {
    const bankUrls = [new URL('../data/questions.json',import.meta.url), new URL('../data/cap-practice.json',import.meta.url)];
    const [responses,supplemental] = await Promise.all([
      Promise.all(bankUrls.map(url=>fetch(url))),
      loadSupplementalQuestionPacks()
    ]);
    if(responses.some(r=>!r.ok))throw new Error('Question bank request failed');
    const coreQuestions=(await Promise.all(responses.map(r=>r.json()))).flat();
    bank = createQuestionBank([...coreQuestions,...supplemental.questions]);
    if(supplemental.warnings.length)console.warn('Supplemental question pack warnings',supplemental.warnings);
    rebuildQuestionRuntime();
    ensureRepairPlan();
    if (bank.diagnostics.length) console.warn('Question bank diagnostics', bank.diagnostics);
    ensureDailyQuest();
    state.adaptiveSkills=refreshPriorities(state.adaptiveSkills,taipeiDate());
    state.adaptiveSubjectWeights=calculateSubjectWeights(state.adaptiveSkills,state.adaptiveSubjectWeights,currentDiagnostic());
    save();
    router = createRouter(routes());
    if(state.activeExam&&!validateSession(state.activeExam,sessionQuestions(state.activeExam))) {
      state.recoveredExam=state.activeExam;state.activeExam=null;save();showToast('上一份測驗資料不完整，已保留備份。請重新選卷。');
      if(window.location.hash==='#/exam')window.location.hash='#/exam-center';
    }
    window.addEventListener('hashchange', () => {updateExamClock();renderRoute();});
    window.addEventListener('visibilitychange',updateExamClock);
    setInterval(updateExamClock,1000);
    updateExamClock();
    renderRoute();
  } catch (error) {
    console.error(error);
    app.innerHTML = '<section class="fatal-state"><span>⚠️</span><h1>題庫載入失敗</h1><p>請檢查網路後重新整理頁面。</p><button onclick="location.reload()">重新載入</button></section>';
  }
}

boot();
