// Built as separate worker scripts, so they load from the page's own origin.
import downloadWorkerUrl from '@m-lab/ndt7/src/ndt7-download-worker.js?worker&url';
import uploadWorkerUrl from '@m-lab/ndt7/src/ndt7-upload-worker.js?worker&url';

export { downloadWorkerUrl, uploadWorkerUrl };
