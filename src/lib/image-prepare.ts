// Prepara uma imagem NO NAVEGADOR antes do envio: confere formato e tamanho (até 10 MB), reduz para o tamanho
// de destino e converte para WebP. Assim uma foto grande de celular/câmera vira algumas centenas de KB e o
// servidor só faz o recorte final (sharp continua lá como garantia).
"use client";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const ACCEPT_ATTR = ACCEPTED_IMAGE_TYPES.join(",");

/** Erro com mensagem pronta para mostrar ao usuário. */
export class ImageError extends Error {}

const mb = (n: number) => (n / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 });

export function checkImageFile(file: File) {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
    const ext = file.name.split(".").pop()?.toUpperCase() ?? "desconhecido";
    throw new ImageError(`Formato não aceito (${file.type || ext}). Use uma imagem JPG, PNG ou WEBP.`);
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new ImageError(`A imagem tem ${mb(file.size)} MB e o máximo é 10 MB. Escolha uma imagem menor.`);
  }
  if (file.size === 0) throw new ImageError("O arquivo está vazio.");
}

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close(): void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch { /* cai no <img> abaixo */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new window.Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new ImageError("Não conseguimos abrir esta imagem. O arquivo pode estar corrompido; tente outra.");
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Reduz a imagem para COBRIR o destino (largura × altura, sem distorcer; o servidor recorta o excesso)
 * e converte para WebP. Imagem menor que o destino não é ampliada aqui.
 */
export async function prepareImage(file: File, target: { width: number; height: number }, quality = 0.9): Promise<File> {
  checkImageFile(file);
  const img = await decode(file);
  try {
    if (!img.width || !img.height) throw new ImageError("Não conseguimos ler o tamanho desta imagem; tente outra.");
    const scale = Math.min(1, Math.max(target.width / img.width, target.height / img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImageError("Seu navegador não conseguiu processar a imagem. Tente outro navegador.");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.source, 0, 0, w, h);
    let blob = await toBlob(canvas, "image/webp", quality);
    // navegador sem WebP no canvas devolve PNG: aí JPEG fica bem menor
    if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", quality);
    if (!blob) throw new ImageError("Seu navegador não conseguiu converter a imagem. Tente outro navegador.");
    const ext = blob.type === "image/webp" ? "webp" : "jpg";
    const base = file.name.replace(/\.[^.]+$/, "") || "imagem";
    return new File([blob], `${base}.${ext}`, { type: blob.type });
  } finally {
    img.close();
  }
}

/** Mensagem para o usuário a partir de qualquer erro (ImageError, resposta da API, rede). */
export function friendlyError(err: unknown, fallback: string): string {
  if (err instanceof ImageError) return err.message;
  const e = err as { response?: { status?: number; data?: { error?: string } }; request?: unknown; message?: string };
  if (e?.response?.data?.error) return e.response.data.error;
  if (e?.response?.status === 413) return "A imagem é grande demais para enviar (máximo 10 MB).";
  if (e?.response?.status === 401 || e?.response?.status === 403) return "Sua sessão expirou. Entre de novo no painel e tente outra vez.";
  if (e?.response?.status) return `${fallback} (erro ${e.response.status}).`;
  if (e?.request) return "Sem resposta do servidor. Confira a internet e tente de novo.";
  return fallback;
}
