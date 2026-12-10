// The web app: the guideline library and motion reviews. server/index.js starts it.
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { config, ROOT } from './config.js';
import { extractDocument, UnsupportedFileError } from './extract.js';
import { addGuideline, deleteGuideline, listGuidelines } from './vectorstore.js';
import { listAnalyses, getAnalysis, deleteAnalysis, stats, setDecision } from './analyze.js';
import { embeddingSpace } from './embeddings.js';
import { startReview, subscribe, cancelReview } from './jobs.js';
import { listModels, resolveProvider, checkOwnKey } from './llm/index.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createApp() {
  const app = express();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes } });

  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));

  app.get('/api/config', (_req, res) => {
    res.json({
      embeddings: embeddingSpace,
      thresholds: { redBelow: config.redBelow, yellowBelow: config.yellowBelow },
      features: { suggestions: config.suggestions, citationCheck: Boolean(config.courtlistenerToken) },
      homeJurisdiction: config.homeJurisdiction.name,
    });
  });

  // The models a review can use, with whether each is usable right now (a provider needs its API key).
  app.get('/api/models', wrap(async (_req, res) => res.json(await listModels())));

  // Checks a visitor's own API key with its provider before a review. The key is not saved or logged.
  app.post('/api/check-key', wrap(async (req, res) => res.json(await checkOwnKey({ apiKey: req.body?.apiKey, model: req.body?.model }))));

  // ---- guideline library --------------------------------------------------------

  app.get('/api/guidelines', (_req, res) => res.json(listGuidelines()));

  app.post(
    '/api/guidelines',
    upload.array('files', 20),
    wrap(async (req, res) => {
      if (!req.files?.length) return res.status(400).json({ error: 'Attach at least one file.' });
      const added = [];
      const failed = [];
      for (const file of req.files) {
        try {
          const doc = await extractDocument(file.buffer, file.originalname, file.mimetype);
          added.push(await addGuideline({ name: file.originalname, title: req.body.title, pages: doc.pages }));
        } catch (err) {
          failed.push({ name: file.originalname, error: err.message });
        }
      }
      res.status(added.length ? 201 : 400).json({ added, failed });
    }),
  );

  app.delete(
    '/api/guidelines/:id',
    wrap(async (req, res) => {
      const ok = await deleteGuideline(req.params.id);
      res.status(ok ? 204 : 404).end();
    }),
  );

  // ---- motion analysis ----------------------------------------------------------

  app.get('/api/analyses', (_req, res) => res.json(listAnalyses()));

  app.get('/api/analyses/:id', (req, res) => {
    const a = getAnalysis(req.params.id);
    if (!a) return res.status(404).json({ error: 'Not found.' });
    res.json({ ...a, stats: stats(a.claims) });
  });

  app.delete('/api/analyses/:id', (req, res) => {
    res.status(deleteAnalysis(req.params.id) ? 204 : 404).end();
  });

  // Starts a review in the background and returns its id right away.
  // Runs on this site's model, or on the visitor's own key if the optional `apiKey` field is set
  // (with an optional `model`). The key is used for this review only: never saved or logged.
  app.post(
    '/api/analyses',
    upload.single('motion'),
    wrap(async (req, res) => {
      const chosen = await resolveProvider({ apiKey: req.body?.apiKey, model: req.body?.model });
      if (chosen.error) return res.status(400).json({ error: chosen.error });
      let motion;
      if (req.file) {
        motion = await extractDocument(req.file.buffer, req.file.originalname, req.file.mimetype);
        motion.name = req.file.originalname;
      } else if (req.body?.text?.trim()) {
        motion = await extractDocument(Buffer.from(req.body.text), 'pasted.txt', 'text/plain');
        motion.name = req.body.name?.trim() || 'Pasted motion';
      } else {
        return res.status(400).json({ error: 'Upload a motion (PDF or text) or paste its text.' });
      }
      res.status(202).json({ id: startReview(motion, chosen) });
    }),
  );

  // Streams a running review's events as newline-delimited JSON (replaying earlier ones first).
  // Disconnecting only stops the stream; the review keeps running.
  app.get('/api/analyses/:id/stream', (req, res) => {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    let unsubscribe;
    const found = subscribe(req.params.id, (event) => {
      if (event === null) {
        res.end();
        return;
      }
      res.write(`${JSON.stringify(event)}\n`);
    });
    if (!found) return res.status(404).json({ error: 'This review is not running.' });
    if (typeof found === 'function') unsubscribe = found;
    req.on('close', () => unsubscribe?.());
  });

  // The judge's decision on one claim: { decision: 'used'|'ignored'|'edited'|null, suggestion?, note? }
  // (null clears it; 'approved' / 'rejected' are still accepted from reviews decided before Use / Ignore / Edit.)
  app.put('/api/analyses/:id/claims/:claimId/review', (req, res) => {
    try {
      const review = setDecision(req.params.id, req.params.claimId, req.body ?? {});
      if (review === null && req.body?.decision != null) return res.status(404).json({ error: 'Not found.' });
      res.json({ review });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/analyses/:id/cancel', (req, res) => {
    res.status(cancelReview(req.params.id) ? 202 : 404).end();
  });

  // ---- errors -------------------------------------------------------------------

  app.use((err, _req, res, _next) => {
    const status = err instanceof UnsupportedFileError || err instanceof multer.MulterError ? 400 : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return res.end();
    res.status(status).json({ error: err.message });
  });

  return app;
}
