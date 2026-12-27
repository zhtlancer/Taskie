const { generationWrite } = require('../utils/data-generation');
module.exports = async function wordPracticeRoutes(app, { wordPracticeService: practice }) {
  app.get('/children/:id/word-practice/items/:itemId/question', async (request, reply) => {
    try { return practice.singlePreview(request.params.id, request.params.itemId, request.user); }
    catch (error) { return reply.code(error.status || 500).send({ error: error.message || '单项加练读取失败' }); }
  });
  app.post('/children/:id/word-practice/items/:itemId/answer', generationWrite(app, request =>
    practice.answerSingle(request.params.id, request.params.itemId, request.body || {}, request.user)));
  app.post('/children/:id/word-practice/collect-preview', async (request, reply) => {
    try { return practice.entryCollectPreview(request.params.id, request.body || {}, request.user); }
    catch (error) { return reply.code(error.status || 500).send({ error:error.message || '词条核对失败' }); }
  });
  app.post('/children/:id/word-practice/collect-entries', generationWrite(app, request =>
    practice.collectEntries(request.params.id, request.body || {}, request.user)));
  app.get('/children/:id/word-practice-history', async(request,reply)=>{
    try{return practice.history(request.params.id,request.query || {},request.user);}
    catch(error){return reply.code(error.status || 500).send({error:error.message || '加练历史读取失败'});}
  });
  app.post('/children/:id/word-practice-history/collect-preview', async(request,reply)=>{
    try { return practice.historyCollectPreview(request.params.id, request.body || {}, request.user); }
    catch(error) { return reply.code(error.status || 500).send({error:error.message || '历史字词检查失败'}); }
  });
  app.post('/children/:id/word-practice-history/collect', generationWrite(app, request =>
    practice.collectHistory(request.params.id, request.body || {}, request.user)));
  app.get('/children/:id/word-practice-summary', async (request, reply) => {
    try {
      if (request.user.role !== 'parent') throw { status:403,message:'需要家长权限' };
      return practice.attention(request.params.id,request.user);
    } catch (error) { return reply.code(error.status || 500).send({error:error.message || '加练摘要读取失败'}); }
  });
  app.get('/children/:id/word-practice', async (request, reply) => {
    try { return practice.overview(request.params.id, request.query?.language, request.user); }
    catch (error) { return reply.code(error.status || 500).send({ error: error.message || '加练清单读取失败' }); }
  });
  app.post('/children/:id/word-practice/:language/:entryId', generationWrite(app, request =>
    practice.add(request.params.id, request.params.language, request.params.entryId, request.body || {}, request.user)));
  app.delete('/children/:id/word-practice/items/:itemId', generationWrite(app, request =>
    practice.remove(request.params.id, request.params.itemId, request.user)));
  app.post('/children/:id/word-practice/:language/start', generationWrite(app, request =>
    practice.start(request.params.id, request.params.language, request.body || {}, request.user)));
  app.get('/children/:id/word-practice/:language/start-preview', async (request,reply)=>{
    try{return practice.startPreview(request.params.id,request.params.language,request.query || {},request.user);}
    catch(error){return reply.code(error.status || 500).send({error:error.message || '待练检查失败'});}
  });
  app.post('/word-study/batches/:id/practice', generationWrite(app, request =>
    practice.collectStudy(request.params.id, request.body || {}, request.user)));
  app.post('/children/:id/word-practice/:language/remove-items', generationWrite(app, request =>
    practice.removeMany(request.params.id,request.params.language,request.body?.ids,request.user)));
};
