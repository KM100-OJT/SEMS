/**
 * Reads a PDF file and returns a student ID photo (JPEG data URL).
 * It first looks for the largest embedded image (for example a 2x2 photo inside a form).
 * If no usable embedded image exists, it renders the first page of the PDF.
 */

let pdfjsPromise = null;

async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import('pdfjs-dist');
      const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      const workerUrl = workerModule.default || workerModule;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

export function isPdfFile(file) {
  if (!file) return false;
  if ((file.type || '').toLowerCase() === 'application/pdf') return true;
  return /\.pdf$/i.test(file.name || '');
}

function waitForObject(objs, objId) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (!done) {
        done = true;
        resolve(value || null);
      }
    };
    try {
      const existing = objs.get(objId);
      if (existing) return finish(existing);
    } catch (err) {
      // Not ready yet, use callback form below.
    }
    try {
      objs.get(objId, finish);
    } catch (err) {
      finish(null);
    }
    setTimeout(() => finish(null), 5000);
  });
}

async function extractPageImages(pdfjs, page) {
  const results = [];
  let opList;
  try {
    opList = await page.getOperatorList();
  } catch (err) {
    return results;
  }
  const OPS = pdfjs.OPS || {};
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (!args || !args.length) continue;
    if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintJpegXObject ||
      fn === OPS.paintImageXObjectRepeat
    ) {
      const objId = args[0];
      if (typeof objId !== 'string') continue;
      const img = await waitForObject(page.objs, objId);
      if (img && img.width && img.height) results.push(img);
    } else if (fn === OPS.paintInlineImageXObject) {
      const img = args[0];
      if (img && img.width && img.height) results.push(img);
    }
  }
  return results;
}

function shrinkCanvasToJpeg(sourceCanvas, maxSize = 480) {
  let width = sourceCanvas.width;
  let height = sourceCanvas.height;
  if (!width || !height) return '';
  if (width > height) {
    if (width > maxSize) {
      height = Math.round((height * maxSize) / width);
      width = maxSize;
    }
  } else if (height > maxSize) {
    width = Math.round((width * maxSize) / height);
    height = maxSize;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(sourceCanvas, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

function imageObjectToJpeg(img, maxSize = 480) {
  const width = img.width;
  const height = img.height;
  if (!width || !height) return '';

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const ctx = srcCanvas.getContext('2d');

  try {
    if (img.bitmap) {
      ctx.drawImage(img.bitmap, 0, 0);
    } else if (img.data && img.data.length) {
      const pixels = width * height;
      const len = img.data.length;
      const channels = len >= pixels * 4 ? 4 : len >= pixels * 3 ? 3 : 1;
      const imageData = ctx.createImageData(width, height);
      const out = imageData.data;
      if (channels === 4) {
        out.set(img.data);
      } else if (channels === 3) {
        for (let i = 0, j = 0; i < pixels; i++, j += 3) {
          out[i * 4] = img.data[j];
          out[i * 4 + 1] = img.data[j + 1];
          out[i * 4 + 2] = img.data[j + 2];
          out[i * 4 + 3] = 255;
        }
      } else {
        for (let i = 0; i < pixels; i++) {
          const v = img.data[i];
          out[i * 4] = v;
          out[i * 4 + 1] = v;
          out[i * 4 + 2] = v;
          out[i * 4 + 3] = 255;
        }
      }
      ctx.putImageData(imageData, 0, 0);
    } else {
      return '';
    }
    return shrinkCanvasToJpeg(srcCanvas, maxSize);
  } catch (err) {
    return '';
  }
}

async function renderFirstPageToJpeg(page, maxSize = 480) {
  const baseViewport = page.getViewport({ scale: 1 });
  const longest = Math.max(baseViewport.width, baseViewport.height) || 1;
  // Render large enough for a sharp photo, then shrink to maxSize.
  const scale = Math.min(4, Math.max(1, 960 / longest));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return shrinkCanvasToJpeg(canvas, maxSize);
}

/**
 * @param {File} file PDF file
 * @returns {Promise<string>} JPEG data URL, or empty string if nothing could be read
 */
export async function extractPhotoFromPdfFile(file) {
  const pdfjs = await loadPdfJs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;

  try {
    let best = null;
    let bestArea = 0;
    const maxPages = Math.min(doc.numPages || 1, 5);

    for (let p = 1; p <= maxPages; p++) {
      try {
        const page = await doc.getPage(p);
        const images = await extractPageImages(pdfjs, page);
        for (const img of images) {
          const area = (img.width || 0) * (img.height || 0);
          if (area > bestArea) {
            bestArea = area;
            best = img;
          }
        }
      } catch (err) {
        // Skip pages that fail to parse.
      }
    }

    if (best && best.width >= 80 && best.height >= 80) {
      const jpeg = imageObjectToJpeg(best, 480);
      if (jpeg) return jpeg;
    }

    // Fallback: render the first page (for example a scanned photo saved as PDF).
    try {
      const firstPage = await doc.getPage(1);
      const jpeg = await renderFirstPageToJpeg(firstPage, 480);
      if (jpeg) return jpeg;
    } catch (err) {
      // Ignore and report failure below.
    }

    return '';
  } finally {
    try {
      await doc.destroy();
    } catch (err) {
      // Ignore cleanup errors.
    }
  }
}
