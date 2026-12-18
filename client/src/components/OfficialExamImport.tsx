/**
 * Importação de prova oficial: o aluno fornece o PDF do caderno e o
 * gabarito definitivo (PDF ou texto colado), confere a prévia com
 * contagens e só então confirma. Nada é gravado antes da confirmação e
 * nenhum arquivo é baixado de fonte externa.
 */
import { useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { FileUp, Loader2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { OfficialExamPreview } from "@shared/officialExamImport";
import { localDayISO } from "@shared/localDay";

type Preview = OfficialExamPreview & { usedAiExtraction: boolean };

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

const ISSUE_LABELS: Record<string, string> = {
  "sem-gabarito": "sem gabarito",
  anulada: "anulada",
  "sem-alternativas": "sem alternativas",
  "gabarito-fora-das-alternativas": "gabarito fora das alternativas",
  duplicada: "já existe no banco",
  "numero-duplicado": "número repetido",
  "sem-disciplina": "sem disciplina reconhecida",
};

export default function OfficialExamImport() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [banca, setBanca] = useState("");
  const [date, setDate] = useState(() => localDayISO());
  const [examFile, setExamFile] = useState<File | null>(null);
  const [examText, setExamText] = useState("");
  const [keyFile, setKeyFile] = useState<File | null>(null);
  const [keyText, setKeyText] = useState("");
  const [useAi, setUseAi] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  const previewMutation = trpc.officialExam.preview.useMutation();
  const importMutation = trpc.officialExam.import.useMutation();

  const buildSource = async () => ({
    examPdfBase64: examFile ? await fileToBase64(examFile) : undefined,
    examText: examFile ? undefined : examText || undefined,
    answerKeyPdfBase64: keyFile ? await fileToBase64(keyFile) : undefined,
    answerKeyText: keyFile ? undefined : keyText || undefined,
    useAi,
  });

  const handlePreview = async () => {
    setBusy(true);
    try {
      const result = await previewMutation.mutateAsync(await buildSource());
      setPreview(result as Preview);
      if (!name.trim() && examFile) {
        setName(examFile.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " "));
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Falha ao ler a prova.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!preview) return;
    if (!name.trim()) {
      toast.error("Dê um nome à prova antes de confirmar.");
      return;
    }
    setBusy(true);
    try {
      const source = await buildSource();
      const result = await importMutation.mutateAsync({
        ...source,
        name: name.trim(),
        banca: banca.trim() || undefined,
        date,
        questions: preview.questions as unknown as Record<string, unknown>[],
      });
      utils.mockExam.list.invalidate();
      toast.success(
        `Prova importada: ${result.imported} questões prontas para resolver.`,
      );
      setPreview(null);
      setOpen(false);
      navigate(`/simulado-inteligente?exam=${result.examId}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Falha ao importar a prova.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="soe-card flex w-full items-start gap-3 p-4 text-left transition-colors hover:border-primary/30"
      >
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-secondary text-primary">
          <FileUp className="h-4 w-4" />
        </span>
        <span>
          <b className="block text-sm">
            Importar prova oficial (PDF + gabarito)
          </b>
          <span className="mt-0.5 block text-[10px] leading-relaxed text-muted-foreground">
            Envie o caderno de questões e o gabarito definitivo da banca. Você
            confere a prévia antes de gravar e resolve como simulado.
          </span>
        </span>
      </button>
    );
  }

  const counts = preview?.counts;

  return (
    <section className="soe-card space-y-4 p-4 sm:p-5">
      <div>
        <h2 className="text-sm font-semibold">
          Importar prova oficial (PDF + gabarito)
        </h2>
        <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">
          Use os arquivos oficiais da banca que você já tem. Questões anuladas,
          sem gabarito ou já existentes ficam fora da prova importada.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5 sm:col-span-1">
          <Label className="text-xs">Nome da prova</Label>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ex.: Transpetro 2026 - Analista de TI"
            className="text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Banca</Label>
          <Input
            value={banca}
            onChange={(event) => setBanca(event.target.value)}
            placeholder="Ex.: CEBRASPE, FGV, FCC"
            className="text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Data da prova</Label>
          <Input
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="text-sm"
          />
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-xs">Caderno de questões (PDF)</Label>
          <Input
            type="file"
            accept="application/pdf"
            className="text-sm"
            onChange={(event) => {
              setExamFile(event.target.files?.[0] || null);
              setPreview(null);
            }}
          />
          <Textarea
            value={examText}
            onChange={(event) => {
              setExamText(event.target.value);
              setPreview(null);
            }}
            placeholder="Ou cole aqui o texto do caderno de questões"
            className="min-h-24 text-xs"
            disabled={Boolean(examFile)}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Gabarito definitivo (PDF)</Label>
          <Input
            type="file"
            accept="application/pdf"
            className="text-sm"
            onChange={(event) => {
              setKeyFile(event.target.files?.[0] || null);
              setPreview(null);
            }}
          />
          <Textarea
            value={keyText}
            onChange={(event) => {
              setKeyText(event.target.value);
              setPreview(null);
            }}
            placeholder="Ou cole o gabarito: 1 A 2 B 3 ANULADA ... (ou só a sequência de letras)"
            className="min-h-24 text-xs"
            disabled={Boolean(keyFile)}
          />
        </div>
      </div>

      <label className="flex items-start gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={useAi}
          onChange={(event) => setUseAi(event.target.checked)}
          className="mt-0.5"
        />
        <span>
          Se o reconhecimento automático falhar, transcrever as questões com a
          minha chave de IA (o gabarito continua vindo só do arquivo oficial).
        </span>
      </label>

      <div className="flex flex-wrap gap-2">
        <Button onClick={handlePreview} disabled={busy} className="gap-2">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Gerar prévia
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            setOpen(false);
            setPreview(null);
          }}
          disabled={busy}
        >
          Cancelar
        </Button>
      </div>

      {preview && counts && (
        <div className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap gap-1.5">
            <Badge>{counts.importable} prontas para importar</Badge>
            <Badge variant="outline">{counts.total} reconhecidas</Badge>
            <Badge variant="outline">
              {preview.mode === "cebraspe"
                ? "Certo/Errado"
                : "Múltipla escolha"}
            </Badge>
            {counts.annulled > 0 && (
              <Badge variant="outline">{counts.annulled} anuladas</Badge>
            )}
            {counts.missingAnswerKey > 0 && (
              <Badge variant="outline">
                {counts.missingAnswerKey} sem gabarito
              </Badge>
            )}
            {counts.duplicates > 0 && (
              <Badge variant="outline">{counts.duplicates} duplicadas</Badge>
            )}
            {counts.withoutAlternatives > 0 && (
              <Badge variant="outline">
                {counts.withoutAlternatives} sem alternativas
              </Badge>
            )}
            {preview.usedAiExtraction && (
              <Badge variant="outline">transcrição por IA incluída</Badge>
            )}
          </div>

          {preview.byDiscipline.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {preview.byDiscipline
                .map((item) => `${item.name}: ${item.importable}/${item.total}`)
                .join(" · ")}
            </p>
          )}

          {preview.warnings.map((warning) => (
            <p key={warning} className="text-xs text-amber-600">
              {warning}
            </p>
          ))}

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
            {preview.questions.slice(0, 30).map((question) => (
              <div
                key={`${question.number}-${question.statement.slice(0, 24)}`}
                className="rounded-md border p-2 text-xs"
              >
                <b>
                  {question.number}. {question.disciplineName}
                </b>{" "}
                <span className="text-muted-foreground">
                  {question.statement.slice(0, 140)}
                  {question.statement.length > 140 ? "..." : ""}
                </span>
                {question.issues.length > 0 && (
                  <span className="mt-1 block text-[10px] text-amber-600">
                    {question.issues
                      .map((issue) => ISSUE_LABELS[issue] || issue)
                      .join(" · ")}
                  </span>
                )}
              </div>
            ))}
            {preview.questions.length > 30 && (
              <p className="text-[10px] text-muted-foreground">
                Mostrando as 30 primeiras de {preview.questions.length}{" "}
                questões.
              </p>
            )}
          </div>

          <Button
            onClick={handleImport}
            disabled={busy || counts.importable === 0}
            className="gap-2"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Confirmar importação ({counts.importable} questões)
          </Button>
        </div>
      )}
    </section>
  );
}
