// Keep malformed legacy OLE chains and compressed XML off the server event loop.
import { parentPort, workerData } from 'node:worker_threads';
import WordExtractor from 'word-extractor';

async function readWord() {
  const doc = await new WordExtractor().extract(Buffer.from(workerData.buffer));
  const text = [
    doc.getBody(),
    doc.getTextboxes({ includeHeadersAndFooters: false }),
    doc.getFootnotes(),
    doc.getEndnotes(),
  ]
    .join('\n')
    .replaceAll('\u0000', '')
    .trim();
  parentPort.postMessage(text.slice(0, 100_000));
}
readWord().catch(() => parentPort.postMessage(null));
