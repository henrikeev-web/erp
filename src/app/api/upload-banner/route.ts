import { NextRequest, NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";
import sharp from "sharp";
import { requireStaff } from "@/lib/api-auth";

export const runtime = "nodejs";

const VALID_TYPES = ["image/jpeg", "image/png", "image/webp"];
// O navegador já reduz e converte para WebP antes de enviar (src/lib/image-prepare.ts); aqui é a garantia.
// Acima de 10 MB o Next corta o corpo da requisição (limite do proxy) e o FormData não abre: ver abaixo.
const MAX_SIZE = 10 * 1024 * 1024;

const PRESETS = {
  desktop: { width: 1400, height: 480 },
  mobile: { width: 800, height: 600 },
};

export async function POST(req: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(req.url);
    const type = searchParams.get("type") as "desktop" | "mobile" | null;
    const preset = type === "mobile" ? PRESETS.mobile : PRESETS.desktop;

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json({ error: "Não foi possível receber a imagem: o arquivo passa de 10 MB ou o envio foi interrompido." }, { status: 413 });
    }
    const file = formData.get("file");

    if (!(file instanceof File)) return NextResponse.json({ error: "Nenhum arquivo enviado" }, { status: 400 });
    if (!VALID_TYPES.includes(file.type)) return NextResponse.json({ error: "Formato inválido. Use JPEG, PNG ou WEBP." }, { status: 400 });
    if (file.size > MAX_SIZE) return NextResponse.json({ error: "Arquivo muito grande. Máximo 10 MB." }, { status: 400 });

    const buffer = Buffer.from(await file.arrayBuffer());
    let optimized: Buffer;
    try {
      optimized = await sharp(buffer)
        .rotate() // respeita a orientação da foto (EXIF)
        .resize(preset.width, preset.height, { fit: "cover", withoutEnlargement: false })
        .webp({ quality: 85 })
        .toBuffer();
    } catch (err) {
      console.error("[upload-banner] imagem ilegível:", (err as Error).message);
      return NextResponse.json({ error: "Não conseguimos abrir esta imagem. O arquivo pode estar corrompido; tente outra." }, { status: 400 });
    }

    const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.webp`;
    const dir = join(process.cwd(), "public", "uploads", "banners");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, filename), optimized);

    return NextResponse.json({ url: `/uploads/banners/${filename}` });
  } catch (err) {
    console.error("[upload-banner]", err);
    return NextResponse.json({ error: "Erro ao salvar a imagem no servidor. Tente de novo." }, { status: 500 });
  }
}
