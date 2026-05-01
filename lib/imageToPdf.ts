import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { PDFDocument } from 'pdf-lib';
import { MAX_INVOICE_PHOTOS } from './invoiceConstants';

const MAX_EDGE_PX = 2048;

export type ImageToPdfResult = {
  pdfUri: string;
  pdfFileName: string;
  dispose: () => Promise<void>;
};

async function normalizeImageUriToJpegTemp(localImageUri: string): Promise<{ base64: string; tempPath: string }> {
  const normalized = await ImageManipulator.manipulateAsync(
    localImageUri,
    [{ resize: { width: MAX_EDGE_PX } }],
    { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG },
  );
  const base64 = await FileSystem.readAsStringAsync(normalized.uri, {
    encoding: 'base64',
  });
  return { base64, tempPath: normalized.uri };
}

async function deleteQuiet(uri: string) {
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    /* ignore */
  }
}

function stripQuery(uri: string): string {
  return uri.split('?')[0]?.split('#')[0] ?? uri;
}

function looksLikePdfPath(uri: string): boolean {
  return stripQuery(uri).toLowerCase().endsWith('.pdf');
}

function isPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, sub as unknown as number[]);
  }
  return btoa(binary);
}

async function readUriAsUint8Array(uri: string): Promise<Uint8Array> {
  const b64 = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' });
  return base64ToUint8Array(b64);
}

/**
 * Converts ordered local file URIs (images and/or PDFs) into one multi-page PDF.
 * - Images: normalized to JPEG, then one page per image.
 * - PDFs: all pages copied in order (each input PDF may have multiple pages).
 */
export async function convertImageUrisToMergedPdf(localAssetUris: string[]): Promise<ImageToPdfResult> {
  if (!localAssetUris.length) {
    throw new Error('No files to convert.');
  }
  if (localAssetUris.length > MAX_INVOICE_PHOTOS) {
    throw new Error(`Too many items (max ${MAX_INVOICE_PHOTOS}).`);
  }

  const jpegTempPaths: string[] = [];
  let pdfUri: string | null = null;

  try {
    const mergedPdf = await PDFDocument.create();

    for (const uri of localAssetUris) {
      const treatAsPdfFirst = looksLikePdfPath(uri);

      if (treatAsPdfFirst) {
        const bytes = await readUriAsUint8Array(uri);
        if (!isPdfMagic(bytes)) {
          throw new Error('Invalid PDF file.');
        }
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const indices = src.getPageIndices();
        const copied = await mergedPdf.copyPages(src, indices);
        copied.forEach((p) => mergedPdf.addPage(p));
        continue;
      }

      try {
        const { base64, tempPath } = await normalizeImageUriToJpegTemp(uri);
        jpegTempPaths.push(tempPath);
        const jpgBytes = base64ToUint8Array(base64);
        const embedded = await mergedPdf.embedJpg(jpgBytes);
        const w = embedded.width;
        const h = embedded.height;
        const page = mergedPdf.addPage([w, h]);
        page.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
      } catch {
        const bytes = await readUriAsUint8Array(uri);
        if (!isPdfMagic(bytes)) {
          throw new Error('Could not read image or PDF.');
        }
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const indices = src.getPageIndices();
        const copied = await mergedPdf.copyPages(src, indices);
        copied.forEach((p) => mergedPdf.addPage(p));
      }
    }

    const outBytes = await mergedPdf.save();
    const outB64 = uint8ArrayToBase64(outBytes);
    const baseDir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
    if (!baseDir) {
      throw new Error('No cache or document directory available.');
    }
    const outPath = `${baseDir}invoice-${Date.now()}.pdf`;
    await FileSystem.writeAsStringAsync(outPath, outB64, { encoding: 'base64' });
    pdfUri = outPath;

    const pdfFileName = `invoice-${Date.now()}.pdf`;

    const dispose = async () => {
      await deleteQuiet(pdfUri!);
      for (const p of jpegTempPaths) {
        await deleteQuiet(p);
      }
    };

    return { pdfUri, pdfFileName, dispose };
  } catch (e) {
    if (pdfUri) await deleteQuiet(pdfUri);
    for (const p of jpegTempPaths) {
      await deleteQuiet(p);
    }
    throw e;
  }
}

/** @deprecated Prefer convertImageUrisToMergedPdf — kept for callers that pass a single URI. */
export async function convertImageUriToSinglePagePdf(localImageUri: string): Promise<ImageToPdfResult> {
  return convertImageUrisToMergedPdf([localImageUri]);
}
