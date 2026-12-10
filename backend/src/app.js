const fs = require('fs');
const path = require('path');
const Fastify = require('fastify');
const multipart = require('@fastify/multipart');
const fastifyStatic = require('@fastify/static');
const fastifyJwt = require('@fastify/jwt');

const config = require('./config');
const { getTodayDate } = require('./utils/date');
const { getDb } = require('./db');

const AuthService = require('./services/auth.service');
const ChildrenService = require('./services/children.service');
const TasksService = require('./services/tasks.service');
const RewardsService = require('./services/rewards.service');
const MistakesService = require('./services/mistakes.service');
const StatsService = require('./services/stats.service');
const CharactersService = require('./services/characters.service');
const EnglishWordsService = require('./services/english-words.service');
const WordBooksService = require('./services/word-books.service');
const WordTestsService = require('./services/word-tests.service');
const { DictionaryService } = require('./services/dictionary');
const RedemptionsService = require('./services/redemptions.service');
const PeriodsService = require('./services/periods.service');
const SkipsService = require('./services/skips.service');
const TimersService = require('./services/timers.service');
const ScheduleService = require('./services/schedule.service');
const TimeStatsService = require('./services/time-stats.service');
const WordStudyService = require('./services/word-study.service');
const HomeworkService = require('./services/homework.service');
const HomeworkStudyService = require('./services/homework-study.service');
const TaskStudyService = require('./services/task-study.service');
const taskStudyRoutes = require('./routes/task-study.routes');
const wordStudyRoutes = require('./routes/word-study.routes');
const { installAuthorization, getSetting } = require('./auth');
const { DeviceRegistry, installDeviceGate, deviceRoutes } = require('./device-auth');
const BackupService = require('./services/backup.service');
const backupRoutes = require('./routes/backups.routes');

const authRoutes = require('./routes/auth.routes');
const childrenRoutes = require('./routes/children.routes');
const templatesRoutes = require('./routes/templates.routes');
const dailyTasksRoutes = require('./routes/daily-tasks.routes');
const rewardsRoutes = require('./routes/rewards.routes');
const statsRoutes = require('./routes/stats.routes');
const mistakesRoutes = require('./routes/mistakes.routes');
const charactersRoutes = require('./routes/characters.routes');
const englishWordsRoutes = require('./routes/english-words.routes');
const dictionaryRoutes = require('./routes/dictionary.routes');
const redemptionsRoutes = require('./routes/redemptions.routes');
const periodsRoutes = require('./routes/periods.routes');
const adhocTasksRoutes = require('./routes/adhoc-tasks.routes');
const skipsRoutes = require('./routes/skips.routes');
const timersRoutes = require('./routes/timers.routes');
const scheduleRoutes = require('./routes/schedule.routes');
const homeworkRoutes = require('./routes/homework.routes');

function buildApp(opts = {}) {
  console.log('  1/4 正在配置 Fastify 与上传目录...');
  const fastify = Fastify({
    logger: opts.logger !== undefined ? opts.logger : true,
    ...opts.fastifyOptions
  });

  // Ensure uploads directory exists
  const uploadDirectory = opts.uploadDir || config.uploadDir;
  if (!fs.existsSync(uploadDirectory)) {
    fs.mkdirSync(uploadDirectory, { recursive: true });
  }

  // Database
  console.log('  2/4 正在连接与初始化 SQLite 数据库...');
  const db = opts.db || getDb(opts.dbPath);

  // Services
  console.log('  3/4 正在实例化业务服务层 (Auth, Tasks, Rewards, Mistakes, Characters)...');
  const authService = new AuthService(db);
  const childrenService = new ChildrenService(db, uploadDirectory);
  const rewardsService = new RewardsService(db);
  const tasksService = new TasksService(db, rewardsService);
  rewardsService.tasksService = tasksService;
  const mistakesService = new MistakesService(db, uploadDirectory);
  const statsService = new StatsService(db, tasksService);
  const charactersService = new CharactersService(db);
  const englishWordsService = new EnglishWordsService(db);
  const wordBooksService = new WordBooksService(db);
  const wordTestsService = new WordTestsService(db);
  const dictionaryService = opts.dictionaryService || new DictionaryService({
    dictDir: opts.dictDir !== undefined ? opts.dictDir : config.dictDir,
    cacheDir: opts.dictCacheDir !== undefined ? opts.dictCacheDir : config.dictCacheDir
  });
  const redemptionsService = new RedemptionsService(db, rewardsService);
  const periodsService = new PeriodsService(db, rewardsService, tasksService);
  const skipsService = new SkipsService(db, tasksService, rewardsService);
  const timersService = new TimersService(db, tasksService, periodsService);
  const scheduleService = new ScheduleService(db);
  const ClassStatsService = require('./services/class-stats.service');
  const classStatsService = new ClassStatsService(db, scheduleService);
  tasksService.classStatsService = classStatsService;
  tasksService.scheduleService = scheduleService;
  const timeStatsService = new TimeStatsService(db);
  const wordStudyService = new WordStudyService(db, rewardsService);
  const wordEntryLearningService = new (require('./services/word-entry-learning.service'))(db, charactersService, englishWordsService, wordStudyService);
  const wordPracticeService = new (require('./services/word-practice.service'))(db, wordTestsService, wordEntryLearningService, wordStudyService);
  wordTestsService.practice = wordPracticeService;
  wordTestsService.learning = new (require('./services/word-test-learning.service'))(db, wordTestsService, charactersService, wordStudyService);
  wordTestsService.learning.entries = wordEntryLearningService;
  tasksService.wordStudyService = wordStudyService;
  statsService.wordStudyService = wordStudyService;
  rewardsService.wordStudyService = wordStudyService;
  const homeworkService = new HomeworkService(db, tasksService, scheduleService);
  const ClassHomeworkService = require('./services/class-homework.service');
  const classHomeworkService = new ClassHomeworkService(db, scheduleService, homeworkService);
  classStatsService.homeworkService = classHomeworkService;
  scheduleService.classHomeworkService = classHomeworkService;
  tasksService.homeworkService = homeworkService;
  const RecurringHomeworkService = require('./services/recurring-homework.service');
  const recurringHomeworkService = new RecurringHomeworkService(db, homeworkService, skipsService);
  homeworkService.recurringService = recurringHomeworkService;
  tasksService.recurringHomeworkService = recurringHomeworkService;
  const homeworkStudyService = new HomeworkStudyService(db, homeworkService, tasksService, timersService);
  const taskStudyService = new TaskStudyService(db, tasksService, timersService);
  tasksService.taskStudyService = taskStudyService;
  timersService.taskStudyService = taskStudyService;
  timersService.homeworkStudyService = homeworkStudyService;
  const {TimerAttentionService}=require('./services/timer-attention.service');
  const timerAttentionService=new TimerAttentionService(db,timersService);
  timersService.attention=timerAttentionService;
  homeworkService.studyService = homeworkStudyService;

  // Decorate fastify with services and db for easy access
  fastify.decorate('db', db);
  fastify.decorate('services', {
    authService,
    childrenService,
    tasksService,
    rewardsService,
    mistakesService,
    statsService,
    charactersService,
    englishWordsService,
    wordBooksService,
    wordTestsService,
    wordPracticeService,
    dictionaryService,
    redemptionsService,
    periodsService,
    skipsService,
    timersService,
    scheduleService,
    classStatsService,
    classHomeworkService,
    timeStatsService,
    wordStudyService,
    wordEntryLearningService,
    homeworkService,
    recurringHomeworkService,
    homeworkStudyService,
    taskStudyService,
    timerAttentionService
  });

  console.log('  4/4 正在挂载路由与静态资源中间件...');


  // Multipart upload support: the shared 10 MiB per-photo limit.
  fastify.register(multipart, {
    limits: {
      fileSize: require('./utils/photo-limits').MAX_PHOTO_SIZE
    }
  });


  // Static file serving for uploads
  fastify.register(fastifyStatic, {
    root: uploadDirectory,
    prefix: '/uploads/'
  });

  // Static file serving for frontend production build (if dist directory exists)
  const clientDistDir = opts.clientDistDir || config.clientDistDir;
  if (clientDistDir && fs.existsSync(clientDistDir)) {
    fastify.register(fastifyStatic, {
      root: clientDistDir,
      prefix: '/',
      decorateReply: false,
      // Stroke data never changes between releases of the same data package.
      setHeaders: (reply, filePath) => {
        if (filePath.includes(`${path.sep}hanzi-data${path.sep}`)) {
          reply.header('cache-control', 'public, max-age=2592000');
        } else if (filePath.endsWith('sw.js')) {
          reply.header('cache-control', 'no-cache, no-store, must-revalidate');
          reply.header('service-worker-allowed', '/');
        }
      }
    });

    fastify.setNotFoundHandler((request, reply) => {
      const url = request.raw.url || '';
      if (url.startsWith('/api') || url.startsWith('/uploads') || url.startsWith('/hanzi-data/')) {
        reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Route not found' });
        return;
      }
      const indexPath = path.join(clientDistDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        reply.type('text/html').send(fs.createReadStream(indexPath));
      } else {
        reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Not found' });
      }
    });
  }

  // JWT
  fastify.register(fastifyJwt, {
    secret: opts.jwtSecret || config.jwtSecret || getSetting(db, 'jwt_secret'),
    sign: { expiresIn: '12h' }
  });
  // The device gate runs before every other check: unauthorized devices only reach the pairing page.
  const deviceRegistry = new DeviceRegistry(db, opts.authorizedTokensFile || config.authorizedTokensFile, { logger: fastify.log });
  fastify.decorate('deviceRegistry', deviceRegistry);
  if (opts.deviceAuth ?? config.deviceAuth) installDeviceGate(fastify, deviceRegistry);
  fastify.register(deviceRoutes, { prefix: '/api', registry: deviceRegistry });
  installAuthorization(fastify, db);
  const intervalHours = opts.backupIntervalHours ?? config.backupIntervalHours;
  const backupService = new BackupService(db, uploadDirectory, opts.backupDir || config.backupDir, opts.backupRetention ?? config.backupRetention);
  fastify.decorate('backupService', backupService);
  const {PushService}=require('./services/push.service');
  const {readDeviceCookie,hashToken}=require('./device-auth');
  const pushService=new PushService({db,registry:deviceRegistry,deviceAuth:opts.deviceAuth ?? config.deviceAuth,
    file:opts.pushStateFile || `${opts.authorizedTokensFile || config.authorizedTokensFile}.push`,send:opts.pushSend});
  fastify.decorate('pushService',pushService);
  const pushHash=request=>hashToken(readDeviceCookie(request) || 'device-auth-disabled');
  const reminderChild=request=>{
    fastify.requireChildAccess(request,request.params.id);
    if(!db.prepare('SELECT 1 FROM children WHERE id=?').get(request.params.id))throw Object.assign(new Error('孩子不存在'),{statusCode:404});
  };
  const write=require('./utils/data-generation').generationWrite;
  fastify.get('/api/children/:id/timer-attention',async request=>{
    reminderChild(request);
    return backupService.exclusive(()=>timerAttentionService.status(request.params.id));
  });
  fastify.post('/api/children/:id/timer-activity',write(fastify,request=>{
    reminderChild(request);
    timerAttentionService.touch(request.params.id);return timerAttentionService.status(request.params.id);
  }));
  fastify.get('/api/children/:id/push-key',async request=>{reminderChild(request);return {public_key:pushService.key(),delivery_error:pushService.lastError || ''};});
  // Read-only POST keeps the delivery endpoint out of query strings and access logs.
  fastify.post('/api/children/:id/push-subscription/status',async request=>backupService.exclusive(()=>{
    fastify.requireCurrentSession(request);reminderChild(request);
    return pushService.status(request.params.id,request.body?.endpoint,pushHash(request));
  }));
  fastify.post('/api/children/:id/push-subscription',write(fastify,request=>{
    reminderChild(request);
    return pushService.subscribe(request.params.id,request.body?.subscription,request.user,pushHash(request));
  }));
  fastify.delete('/api/children/:id/push-subscription',write(fastify,request=>{
    reminderChild(request);
    return pushService.unsubscribe(request.params.id,request.body?.endpoint,pushHash(request));
  }));
  let attentionTimer,attentionJob;
  const pollAttention=()=>{
    if(attentionJob)return attentionJob;
    attentionJob=(async()=>{
    try{
      const events=await backupService.exclusive(()=>timerAttentionService.due());
      for(const event of events)await pushService.notify(event);
    }catch{fastify.log.warn('计时提醒检查失败，将在下一轮重试');}
    finally{attentionJob=null;}
    })();
    return attentionJob;
  };
  fastify.addHook('onReady',async()=>{
    if((opts.timerAttentionIntervalMs ?? 30000)>0){attentionTimer=setInterval(pollAttention,opts.timerAttentionIntervalMs || 30000);attentionTimer.unref();}
  });
  // Expire stale timers before a real operation can bank hours beyond its deadline.
  // Passive polling never refreshes last_activity_at.
  fastify.addHook('preHandler',async request=>{
    if(!request.user || !request.routeOptions.url.startsWith('/api/'))return;
    let childId=request.routeOptions.url.startsWith('/api/children/:id/')?request.params.id:null;
    for(const [prefix,table]of [['/api/daily-tasks/','daily_tasks'],['/api/homework/','homework_records']])
      if(request.routeOptions.url.startsWith(prefix))childId=db.prepare(`SELECT child_id FROM ${table} WHERE id=?`).get(request.params.id)?.child_id;
    if(!childId)return;
    fastify.requireChildAccess(request,childId);
    request.timerAttentionChild=childId;
    await backupService.exclusive(()=>{
      fastify.requireCurrentSession(request);
      timerAttentionService.expire(childId);
    });
  });
  fastify.addHook('onResponse',async(request,reply)=>{
    if(!request.timerAttentionChild || reply.statusCode>=400 || ['GET','HEAD','OPTIONS'].includes(request.method) || request.routeOptions.url.includes('push-subscription'))return;
    await backupService.exclusive(()=>{
      try{fastify.requireCurrentSession(request);}catch{return;}
      const generation=request.headers['x-taskie-data-generation'];
      if(generation!==undefined && generation!==require('./utils/data-generation').dataGeneration(db))return;
      timerAttentionService.touch(request.timerAttentionChild);
    });
  });
  fastify.register(backupRoutes, { prefix: '/api/backups', backupService, authService, intervalHours });
  let backupTimer;
  fastify.addHook('onReady', async () => {
    if (!(intervalHours > 0)) return;
    const run = async () => {
      try { await backupService.create('scheduled'); }
      catch (error) { backupService.lastError = error.message; fastify.log.error(error, '自动备份失败'); }
    };
    const latest = backupService.list()[0];
    if (!latest || Date.now() - new Date(latest.created_at).getTime() >= intervalHours * 3600000) run();
    backupTimer = setInterval(run, intervalHours * 3600000);
    backupTimer.unref();
  });
  // Stop index workers before waiting for in-flight HTTP queries to drain.
  fastify.addHook('preClose', async () => {
    await dictionaryService.close();
  });
  fastify.addHook('onClose', async () => {
    clearInterval(backupTimer);
    clearInterval(attentionTimer);
    await attentionJob;
    await backupService.operation;
    await Promise.allSettled(backupService.manifestReads.values());
  });

  // Health check
  fastify.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));
  fastify.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));
  // The family calendar for pages that show dates: devices may use another time zone.
  fastify.get('/api/calendar', async () => ({ time_zone: config.timeZone, today: getTodayDate() }));

  // Register API routes
  fastify.register(authRoutes, { prefix: '/api/auth', authService });
  fastify.register(childrenRoutes, { prefix: '/api/children', childrenService });
  fastify.register(templatesRoutes, { prefix: '/api/task-templates', tasksService });
  fastify.register(dailyTasksRoutes, { prefix: '/api/daily-tasks', tasksService });
  fastify.register(rewardsRoutes, { prefix: '/api', rewardsService });
  fastify.register(statsRoutes, { prefix: '/api', statsService, timeStatsService });
  fastify.register(mistakesRoutes, { prefix: '/api/mistakes', mistakesService, uploadDir: uploadDirectory });
  fastify.register(charactersRoutes, { prefix: '/api/characters', charactersService });
  fastify.register(require('./routes/word-books.routes'), { prefix: '/api/word-books', wordBooksService });
  fastify.register(require('./routes/word-tests.routes'), { prefix: '/api/word-tests', wordTestsService });
  fastify.register(require('./routes/word-practice.routes'), { prefix: '/api', wordPracticeService });
  fastify.register(englishWordsRoutes, { prefix: '/api/english-words', englishWordsService, dictionaryService });
  fastify.register(dictionaryRoutes, { prefix: '/api/dictionary', dictionaryService });
  fastify.register(redemptionsRoutes, { prefix: '/api', redemptionsService });
  fastify.register(periodsRoutes, { prefix: '/api', periodsService });
  fastify.register(adhocTasksRoutes, { prefix: '/api', tasksService });
  fastify.register(skipsRoutes, { prefix: '/api', skipsService });
  fastify.register(timersRoutes, { prefix: '/api', timersService, tasksService, periodsService });
  fastify.register(taskStudyRoutes, { prefix: '/api', taskStudyService });
  fastify.register(scheduleRoutes, { prefix: '/api', scheduleService, classStatsService });
  fastify.register(wordStudyRoutes, { prefix: '/api', wordStudyService, wordEntryLearningService });
  fastify.register(homeworkRoutes, { prefix: '/api', homeworkService, homeworkStudyService, recurringHomeworkService });

  return fastify;
}

module.exports = buildApp;
