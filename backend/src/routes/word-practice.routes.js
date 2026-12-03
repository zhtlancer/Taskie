const { generationWrite } = require('../utils/data-generation');
module.exports = async function wordPracticeRoutes(app, { wordPracticeService: practice }) {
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
  app.post('/word-study/batches/:id/practice', generationWrite(app, request =>
    practice.collectStudy(request.params.id, request.body || {}, request.user)));
};
