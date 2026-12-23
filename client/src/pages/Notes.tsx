import { useState, useRef, useEffect, Fragment } from "react";
import { trpc } from "@/lib/trpc";
import {
  Search,
  Plus,
  FileText,
  Trash2,
  Upload,
  Sparkles,
  ChevronLeft,
  Bold,
  Italic,
  Underline,
  Highlighter,
  List,
  ListOrdered,
  AlignLeft,
  AlignCenter,
  ImagePlus,
  Check,
  Clock,
  Download,
  ChevronRight,
  X,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import { escapeHtml, sanitizeRichTextHtml } from "@/lib/sanitize";

type NoteDraft = {
  id: number;
  title: string;
  content: string;
  disciplineId: number;
  topicId?: number;
  failed?: boolean;
};

const draftKey = "soe-note-drafts";

function readDrafts(): Record<number, NoteDraft> {
  try {
    return JSON.parse(localStorage.getItem(draftKey) || "{}") ?? {};
  } catch {
    return {};
  }
}

function RichEditor({
  value,
  onChange,
  placeholder,
  onAiAction,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  onAiAction: (action: any) => Promise<void>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const lastHtml = useRef<string | null>(null);
  const selectionRange = useRef<Range | null>(null);
  const [showAiMenu, setShowAiMenu] = useState(false);

  const handleAiAction = async (action: any) => {
    setShowAiMenu(false);
    const selection =
      selectionRange.current?.toString() || window.getSelection()?.toString();
    if (!selection) {
      toast.error("Selecione um trecho do texto primeiro.");
      return;
    }
    const loadingId = toast.loading("IA processando...");
    try {
      await onAiAction({ action, text: selection });
      toast.dismiss(loadingId);
    } catch (err: any) {
      toast.dismiss(loadingId);
      toast.error(err.message || "Erro IA");
    }
  };

  useEffect(() => {
    // Eco da própria digitação: o DOM já é a fonte, resetar perderia o cursor.
    if (value === lastHtml.current) return;
    // Nota pode vir de sync/importação: nunca entra crua no DOM.
    const clean = sanitizeRichTextHtml(value);
    if (ref.current && ref.current.innerHTML !== clean) {
      ref.current.innerHTML = clean;
      lastHtml.current = clean;
    }
  }, [value]);

  useEffect(() => {
    const remember = () => {
      const selection = window.getSelection();
      if (
        selection?.rangeCount &&
        ref.current?.contains(selection.anchorNode)
      ) {
        selectionRange.current = selection.getRangeAt(0).cloneRange();
      }
    };
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, []);

  const exec = (cmd: string, val?: string) => {
    ref.current?.focus();
    if (
      selectionRange.current &&
      ref.current?.contains(selectionRange.current.startContainer)
    ) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(selectionRange.current);
    }
    document.execCommand(cmd, false, val);
    handleInput();
  };

  const handleInput = () => {
    const html = ref.current?.innerHTML ?? "";
    if (html !== lastHtml.current) {
      lastHtml.current = html;
      onChange(html);
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const html = e.clipboardData.getData("text/html");
    if (!html) return;
    e.preventDefault();
    document.execCommand("insertHTML", false, sanitizeRichTextHtml(html));
    handleInput();
  };

  const insertImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const src = ev.target?.result as string;
      ref.current?.focus();
      document.execCommand("insertImage", false, src);
      handleInput();
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const toolbarGroups = [
    [
      { icon: <Bold size={16} />, cmd: "bold", title: "Negrito" },
      { icon: <Italic size={16} />, cmd: "italic", title: "Itálico" },
      { icon: <Underline size={16} />, cmd: "underline", title: "Sublinhado" },
      {
        icon: <Highlighter size={16} />,
        cmd: "hiliteColor",
        val: "#fef08a",
        title: "Destacar",
      },
    ],
    [
      {
        icon: <span className="text-xs font-black">H1</span>,
        cmd: "formatBlock",
        val: "H2",
        title: "Título",
      },
      {
        icon: <span className="text-xs font-bold">H2</span>,
        cmd: "formatBlock",
        val: "H3",
        title: "Subtítulo",
      },
    ],
    [
      { icon: <List size={16} />, cmd: "insertUnorderedList", title: "Lista" },
      {
        icon: <ListOrdered size={16} />,
        cmd: "insertOrderedList",
        title: "Numerada",
      },
    ],
    [
      { icon: <AlignLeft size={16} />, cmd: "justifyLeft", title: "Esquerda" },
      {
        icon: <AlignCenter size={16} />,
        cmd: "justifyCenter",
        title: "Centro",
      },
    ],
  ];

  return (
    <div className="flex flex-col h-full bg-transparent overflow-hidden">
      <input
        ref={imgInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={insertImage}
      />

      <div
        id="tour-notes-toolbar"
        className="flex items-center gap-1 px-2 md:px-6 py-2 border-b border-border/70 bg-secondary/20 relative"
      >
        <div className="flex-1 flex items-center gap-1 overflow-x-auto no-scrollbar scroll-smooth mask-fade-right pr-12">
          {toolbarGroups.map((group, gi) => (
            <Fragment key={gi}>
              {gi > 0 && (
                <div className="w-px h-5 bg-secondary/60 mx-1 shrink-0" />
              )}
              {group.map((btn) => (
                <button
                  key={btn.cmd + (btn.val ?? "")}
                  title={btn.title}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => exec(btn.cmd, btn.val)}
                  className="w-12 h-12 md:w-9 md:h-9 shrink-0 rounded-md flex items-center justify-center hover:bg-secondary/60 text-muted-foreground hover:text-foreground transition-all active:scale-90"
                >
                  {btn.icon}
                </button>
              ))}
            </Fragment>
          ))}
          <div className="w-px h-5 bg-secondary/60 mx-1 shrink-0" />
          <button
            aria-label="Inserir imagem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => imgInputRef.current?.click()}
            className="w-12 h-12 md:w-9 md:h-9 shrink-0 rounded-md flex items-center justify-center hover:bg-secondary/60 text-muted-foreground hover:text-foreground transition-all"
          >
            <ImagePlus size={16} />
          </button>
        </div>

        <div
          id="tour-notes-ai"
          className="absolute right-2 md:right-6 top-1/2 -translate-y-1/2 flex items-center pl-4 bg-gradient-to-l from-[var(--app-bg)] via-[var(--app-bg)] to-transparent"
        >
          <div className="relative">
            <button
              aria-label="Ações de IA"
              aria-expanded={showAiMenu}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setShowAiMenu(!showAiMenu)}
              className="flex items-center gap-2 px-3 py-2 rounded-md bg-[var(--primary)] text-[var(--primary-foreground)] text-[10px] font-black uppercase tracking-widest shadow-lg shadow-[var(--primary-shadow)] hover:brightness-110 active:scale-95 transition-all"
            >
              <Sparkles size={14} />{" "}
              <span className="hidden sm:inline">IA</span>
            </button>

            <AnimatePresence>
              {showAiMenu && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: 10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 10 }}
                  className="absolute top-full right-0 mt-3 p-1.5 rounded-lg shadow-2xl z-[100] w-52 bg-[var(--card-bg)] border border-border backdrop-blur-3xl overflow-hidden"
                >
                  {[
                    { id: "summarize", label: "Resumir Seleção" },
                    { id: "improve", label: "Melhorar Escrita" },
                    { id: "explain", label: "Simplificar Conceito" },
                    { id: "autocomplete", label: "Expandir Ideia" },
                  ].map((a) => (
                    <button
                      key={a.id}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleAiAction(a.id)}
                      className="w-full text-left px-4 py-3 text-[10px] font-black uppercase tracking-widest rounded-md hover:bg-secondary/40 transition-all opacity-60 hover:opacity-100"
                    >
                      {a.label}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto custom-scrollbar px-4 md:px-12 py-6">
        <div
          ref={ref}
          contentEditable
          role="textbox"
          aria-label="Conteúdo da anotação"
          aria-multiline="true"
          suppressContentEditableWarning
          onInput={handleInput}
          onKeyDown={handleInput}
          onPaste={handlePaste}
          className="w-full h-full min-h-[400px] text-base outline-none leading-loose selection:bg-[var(--primary-bg-subtle)]"
          style={{ color: "var(--app-fg)" }}
          data-placeholder={placeholder}
        />
        <style>{`
          .mask-fade-right { mask-image: linear-gradient(to right, black 85%, transparent 100%); }
          [contenteditable]::selection { background: var(--primary-bg-subtle); color: var(--primary); }
          [contenteditable]:empty:before { content: attr(data-placeholder); color: var(--muted-text); opacity: 0.3; pointer-events: none; }
          [contenteditable] h2 { font-size: 2em; font-weight: 950; margin: 1.5em 0 0.5em; color: var(--app-fg); letter-spacing: -0.03em; line-height: 1.1; }
          [contenteditable] h3 { font-size: 1.5em; font-weight: 800; margin: 1.2em 0 0.4em; color: var(--primary); letter-spacing: -0.01em; }
          [contenteditable] p { margin: 1em 0; line-height: 1.8; opacity: 0.8; font-size: 1.05em; }
          [contenteditable] b, [contenteditable] strong { font-weight: 800; color: var(--app-fg); }
          [contenteditable] img { max-width: 100%; border-radius: 1.5rem; margin: 2em 0; box-shadow: 0 20px 40px rgba(0,0,0,0.3); border: 1px solid var(--card-border); }
        `}</style>
      </div>
    </div>
  );
}

export default function Notes() {
  const utils = trpc.useUtils();
  const notesQuery = trpc.note.list.useQuery();
  const notes = notesQuery.data ?? [];
  const { data: disciplines = [] } = trpc.discipline.list.useQuery();
  const { data: topicsData } = trpc.topic.list.useQuery({});
  const allTopics = (topicsData as any)?.topics ?? topicsData ?? [];

  const upsertNote = trpc.note.upsert.useMutation({
    onSuccess: () => {
      utils.note.list.invalidate();
    },
    onError: () => toast.error("Não foi possível criar a anotação."),
  });
  const deleteNote = trpc.note.delete.useMutation({
    onSuccess: (_result, { id }) => {
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      const next = { ...draftsRef.current };
      delete next[id];
      storeDrafts(next);
      utils.note.list.invalidate();
      toast.success("Excluído.");
      setActiveNoteId(null);
    },
  });
  const generateFlashcardsMut = trpc.ai.generateFlashcardsFromText.useMutation({
    onSuccess: (data) => {
      toast.success(`${(data as any).createdCount} flashcards criados!`);
      utils.flashcard.list.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const [activeNoteId, setActiveNoteId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [filterDisciplineId, setFilterDisciplineId] = useState<number | null>(
    null,
  );
  const [isCreating, setIsCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDisciplineId, setNewDisciplineId] = useState<number | "">("");
  const [newTopicId, setNewTopicId] = useState<number | "">("");
  const importFileRef = useRef<HTMLInputElement>(null);

  const activeNote = notes.find((n) => n.id === activeNoteId);
  const [drafts, setDrafts] = useState(readDrafts);
  const draftsRef = useRef(drafts);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const writes = useRef(new Map<number, Promise<void>>());
  const [importText, setImportText] = useState("");
  const [readingFile, setReadingFile] = useState(false);
  const activeDraft = activeNote ? drafts[activeNote.id] : undefined;
  const editorContent = activeDraft?.content ?? activeNote?.content ?? "";

  const storeDrafts = (next: Record<number, NoteDraft>) => {
    draftsRef.current = next;
    setDrafts(next);
    try {
      localStorage.setItem(draftKey, JSON.stringify(next));
    } catch {
      // O rascunho continua disponível enquanto a tela estiver aberta.
    }
  };

  const saveDraft = (id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    const draft = draftsRef.current[id];
    if (!draft) return;
    const previous = writes.current.get(id) ?? Promise.resolve();
    const write = previous.then(async () => {
      if (draftsRef.current[id] !== draft) return;
      try {
        const { failed: _failed, ...input } = draft;
        await utils.client.note.upsert.mutate(input);
        utils.note.list.setData(undefined, (saved) =>
          saved?.map((note) => (note.id === id ? { ...note, ...input } : note)),
        );
        if (draftsRef.current[id] !== draft) return;
        const next = { ...draftsRef.current };
        delete next[id];
        storeDrafts(next);
      } catch {
        if (draftsRef.current[id] !== draft) return;
        storeDrafts({ ...draftsRef.current, [id]: { ...draft, failed: true } });
        toast.error("Falha ao salvar. O rascunho foi mantido.");
      }
    });
    writes.current.set(id, write);
    void write.finally(() => {
      if (writes.current.get(id) === write) writes.current.delete(id);
    });
  };

  const draftActions = useRef({ saveDraft });
  draftActions.current.saveDraft = saveDraft;
  useEffect(() => {
    const pending = timers.current;
    const actions = draftActions.current;
    return () => {
      for (const id of [...pending.keys()]) actions.saveDraft(id);
    };
  }, []);

  const selectNote = (id: number | null) => {
    if (
      activeNoteId &&
      activeNoteId !== id &&
      timers.current.has(activeNoteId)
    ) {
      saveDraft(activeNoteId);
    }
    setActiveNoteId(id);
  };

  const updateDraft = (
    note: NonNullable<typeof activeNote>,
    delta: Partial<Pick<NoteDraft, "title" | "content">>,
  ) => {
    const existing = draftsRef.current[note.id] ?? {
      id: note.id,
      title: note.title,
      content: note.content,
      disciplineId: note.disciplineId,
      topicId: note.topicId ?? undefined,
    };
    const draft = { ...existing, ...delta, failed: false };
    storeDrafts({ ...draftsRef.current, [note.id]: draft });
    clearTimeout(timers.current.get(note.id));
    timers.current.set(
      note.id,
      setTimeout(() => saveDraft(note.id), 1500),
    );
  };

  const handleAiAction = async ({
    action,
    text,
  }: {
    action: string;
    text: string;
  }) => {
    const stats = await utils.dashboard.getStats.fetch();
    const apiKey = (stats?.settings as any)?.aiApiKey;
    const provider = (stats?.settings as any)?.aiProvider;

    const res = await (utils.client.ai.processText as any).mutate({
      action,
      text,
      apiKey,
      provider,
    });
    if (activeNote) {
      const currentContent =
        draftsRef.current[activeNote.id]?.content ?? editorContent;
      updateDraft(activeNote, {
        content:
          currentContent + `<blockquote>${escapeHtml(res.result)}</blockquote>`,
      });
    }
  };

  const handleGenerateFlashcards = async () => {
    if (!activeNote) return;
    const stats = await utils.dashboard.getStats.fetch();
    const apiKey = (stats?.settings as any)?.aiApiKey;
    const provider = (stats?.settings as any)?.aiProvider;

    generateFlashcardsMut.mutate({
      text: editorContent.replace(/<[^>]+>/g, " "),
      disciplineId: activeNote.disciplineId,
      topicId: activeNote.topicId ?? undefined,
      noteId: activeNote.id,
      apiKey,
      provider,
    });
  };

  const handleCreate = () => {
    if (!newTitle || !newDisciplineId) return;
    upsertNote.mutate(
      {
        title: newTitle,
        disciplineId: Number(newDisciplineId),
        topicId: newTopicId ? Number(newTopicId) : undefined,
        content: importText
          ? escapeHtml(importText)
              .split(/\r?\n/)
              .map((line) => `<p>${line}</p>`)
              .join("")
          : "",
      },
      {
        onSuccess: (res: any) => {
          setIsCreating(false);
          setNewTitle("");
          setNewDisciplineId("");
          setNewTopicId("");
          setImportText("");
          selectNote(res.id);
        },
      },
    );
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setReadingFile(true);
    try {
      const lowerName = file.name.toLowerCase();
      let text: string;
      if (lowerName.endsWith(".pdf")) {
        const { extractPagesFromBase64 } = await import("@/lib/pdfText");
        const encoded = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("Erro ao ler o PDF."));
          reader.readAsDataURL(file);
        });
        text = (await extractPagesFromBase64(encoded)).join("\n\n");
      } else if (lowerName.endsWith(".txt")) {
        text = await file.text();
      } else {
        throw new Error("Selecione um TXT ou PDF com texto.");
      }
      if (!text.trim())
        throw new Error("O arquivo não contém texto selecionável.");
      setImportText(text);
      setNewTitle(file.name.replace(/\.[^.]+$/, ""));
      setIsCreating(true);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Erro ao ler o arquivo.",
      );
    } finally {
      setReadingFile(false);
    }
  };

  const filteredNotes = notes.filter((n) => {
    const matchesSearch =
      n.title.toLowerCase().includes(search.toLowerCase()) ||
      n.content.toLowerCase().includes(search.toLowerCase());
    const matchesDisc = filterDisciplineId
      ? n.disciplineId === filterDisciplineId
      : true;
    return matchesSearch && matchesDisc;
  });

  return (
    <div className="flex h-[calc(100vh-10.5rem)] md:h-[calc(100vh-4rem)] -mx-3 -mb-3 md:-mx-6 md:-mb-6 overflow-hidden bg-[var(--app-bg)] relative">
      <div
        id="tour-notes-sidebar"
        className={`${activeNoteId ? "hidden md:flex" : "flex"} flex flex-col w-full md:w-[320px] shrink-0 border-r border-border/70 bg-secondary/20 backdrop-blur-3xl transition-all`}
      >
        <div className="p-4 md:p-6 space-y-4 md:space-y-6">
          <div className="flex items-center justify-between">
            <h1
              className="text-xl font-black tracking-tight"
              style={{ color: "var(--app-fg)" }}
            >
              Anotações
            </h1>
            {notesQuery.isSuccess && (
              <p className="text-[9px] text-muted-foreground">
                {notes.length} notas · {filteredNotes.length} no filtro
              </p>
            )}
            <button
              onClick={() => setIsCreating(true)}
              className="w-10 h-10 rounded-md bg-[var(--primary)] text-[var(--primary-foreground)] shadow-lg shadow-[var(--primary-shadow)] active:scale-95 transition-all flex items-center justify-center"
            >
              <Plus size={20} />
            </button>
          </div>

          <div id="tour-notes-search" className="relative">
            <Search
              className="absolute left-3 top-1/2 -translate-y-1/2 opacity-20"
              size={14}
            />
            <input
              placeholder="Buscar no acervo..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-4 py-3 rounded-lg text-xs outline-none bg-secondary/40 border border-border/70 focus:border-[var(--primary-border)] transition-all"
            />
          </div>

          <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
            <button
              onClick={() => setFilterDisciplineId(null)}
              className={`text-[9px] shrink-0 font-black uppercase tracking-widest px-4 py-2 rounded-md border transition-all ${!filterDisciplineId ? "bg-[var(--primary)] text-[var(--primary-foreground)] border-[var(--primary)]" : "bg-secondary/40 text-muted-foreground border-border/70"}`}
            >
              Todos
            </button>
            {disciplines
              .filter((d: any) =>
                notes.some((n: any) => n.disciplineId === d.id),
              )
              .map((d: any) => (
                <button
                  key={d.id}
                  onClick={() => setFilterDisciplineId(d.id)}
                  className={`text-[9px] shrink-0 font-black uppercase tracking-widest px-4 py-2 rounded-md border transition-all ${filterDisciplineId === d.id ? "text-primary-foreground" : "text-muted-foreground border-border/70"}`}
                  style={{
                    backgroundColor:
                      filterDisciplineId === d.id ? d.color : undefined,
                    borderColor:
                      filterDisciplineId === d.id ? d.color : undefined,
                  }}
                >
                  {d.name.split(" ")[0]}
                </button>
              ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 space-y-2 custom-scrollbar pb-20">
          {notesQuery.isLoading && <p role="status">Carregando anotações…</p>}
          {notesQuery.isError && (
            <div role="alert" className="space-y-2 text-sm">
              <p>Não foi possível carregar as anotações.</p>
              <button
                className="underline"
                onClick={() => void notesQuery.refetch()}
              >
                Tentar de novo
              </button>
            </div>
          )}
          {notesQuery.isSuccess && !filteredNotes.length && (
            <p className="text-sm text-muted-foreground">
              {notes.length
                ? "Nenhuma nota neste filtro."
                : "Nenhuma anotação criada."}
            </p>
          )}
          {filteredNotes.map((note) => {
            const disc = disciplines.find(
              (d: any) => d.id === note.disciplineId,
            );
            const isActive = activeNoteId === note.id;
            return (
              <button
                type="button"
                key={note.id}
                onClick={() => selectNote(note.id)}
                className={`group w-full text-left p-4 rounded-lg cursor-pointer transition-all border ${isActive ? "bg-[var(--primary-bg-subtle)] border-[var(--primary-border)] shadow-inner" : "border-transparent hover:bg-secondary/40"}`}
              >
                <div className="flex items-center gap-2 mb-2">
                  {disc && (
                    <div
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ background: disc.color }}
                    />
                  )}
                  <span className="text-[9px] font-black uppercase tracking-widest opacity-40">
                    {disc?.name || "Geral"}
                  </span>
                  <span className="ml-auto text-[8px] font-black opacity-20">
                    {format(parseISO(note.updatedAt), "dd/MM", {
                      locale: ptBR,
                    })}
                  </span>
                </div>
                <h3
                  className={`text-xs font-black truncate ${isActive ? "text-[var(--primary)]" : "text-foreground"}`}
                >
                  {note.title}
                </h3>
                <p className="text-[10px] mt-1 opacity-30 line-clamp-1 leading-relaxed">
                  {note.content.replace(/<[^>]+>/g, " ").trim() || "Vazio"}
                </p>
              </button>
            );
          })}
        </div>

        <div className="p-4 border-t border-border/70 mt-auto">
          <button
            disabled={readingFile}
            onClick={() => importFileRef.current?.click()}
            className="w-full flex items-center justify-center gap-2 py-4 rounded-lg border-2 border-dashed border-border/70 text-[10px] font-black uppercase tracking-widest opacity-40 hover:opacity-100 transition-all active:scale-[0.98]"
          >
            <Upload size={14} /> Importar Arquivo
          </button>
        </div>
      </div>

      <main className="flex-1 flex flex-col min-w-0 bg-transparent overflow-hidden">
        {activeNote ? (
          <>
            <div className="px-4 md:px-8 py-3 md:py-4 border-b border-border/70 flex items-center justify-between gap-2 md:gap-6 backdrop-blur-md">
              <div className="flex-1 flex items-center gap-2 md:gap-4 min-w-0">
                <button
                  aria-label="Voltar para anotações"
                  onClick={() => selectNote(null)}
                  className="md:hidden p-3 rounded-md bg-secondary/40 text-[var(--primary)] shrink-0"
                >
                  <ChevronLeft size={20} />
                </button>
                <input
                  aria-label="Título da anotação"
                  value={activeDraft?.title ?? activeNote.title}
                  onChange={(e) =>
                    updateDraft(activeNote, { title: e.target.value })
                  }
                  className="bg-transparent border-none outline-none w-full text-base md:text-2xl font-black tracking-tight text-[var(--app-fg)]"
                />
              </div>

              <div className="flex items-center gap-2 md:gap-3 shrink-0">
                <div
                  role="status"
                  className="flex items-center gap-1.5 px-2 py-2 rounded-md bg-secondary/40 border border-border/70"
                >
                  {activeDraft ? (
                    <Clock
                      size={12}
                      className="text-[var(--accent-amber)] animate-pulse"
                    />
                  ) : (
                    <Check size={12} className="text-[var(--accent-green)]" />
                  )}
                  <span className="text-[9px] font-black uppercase tracking-widest opacity-40">
                    {activeDraft?.failed ? (
                      <button onClick={() => saveDraft(activeNote.id)}>
                        Tentar salvar
                      </button>
                    ) : activeDraft ? (
                      "Salvando…"
                    ) : (
                      "Salvo"
                    )}
                  </span>
                </div>
                <button
                  data-testid="btn-generate-flashcards"
                  onClick={handleGenerateFlashcards}
                  disabled={generateFlashcardsMut.isPending}
                  className="p-3.5 md:px-4 md:py-2 rounded-md bg-[var(--primary)] text-[var(--primary-foreground)] shadow-lg shadow-[var(--primary-shadow)] active:scale-90 transition-all"
                >
                  <Sparkles size={18} />
                </button>
                <button
                  data-testid="btn-delete-note"
                  onClick={() => {
                    if (confirm("Excluir anotação?"))
                      deleteNote.mutate({ id: (activeNote as any).id });
                  }}
                  className="p-3.5 rounded-md hover:bg-rose-500/10 text-muted-foreground/70 hover:text-rose-500 transition-all active:scale-90"
                >
                  <Trash2 size={20} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-hidden">
              <RichEditor
                key={(activeNote as any).id}
                value={editorContent}
                onChange={(content) => updateDraft(activeNote, { content })}
                onAiAction={handleAiAction}
                placeholder="Comece a escrever..."
              />
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-6 md:p-12 text-center">
            <div className="relative mb-10">
              <div className="absolute inset-0 bg-[var(--primary)] blur-3xl opacity-10 animate-pulse" />
              <div className="relative p-10 rounded-[3.5rem] bg-secondary/20 border border-border/70 shadow-2xl">
                <FileText size={64} className="text-muted-foreground/40" />
              </div>
            </div>
            <div className="space-y-4 mb-10 max-w-xs mx-auto">
              <h2
                className="text-2xl md:text-3xl font-black tracking-tight"
                style={{ color: "var(--app-fg)" }}
              >
                Sua Biblioteca Mental
              </h2>
              <p className="text-xs md:text-sm opacity-30 leading-relaxed">
                Organize seus conhecimentos em resumos ricos e deixe a IA
                transformar tudo em flashcards automaticamente.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-4 w-full max-w-[280px] sm:max-w-none justify-center">
              <button
                onClick={() => setIsCreating(true)}
                className="px-8 py-4 rounded-lg bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-xs uppercase tracking-widest shadow-2xl shadow-[var(--primary-shadow)] hover:brightness-110 active:scale-95 transition-all"
              >
                + Nova Anotação
              </button>
              <button
                disabled={readingFile}
                onClick={() => importFileRef.current?.click()}
                className="px-8 py-4 rounded-lg bg-secondary/40 border border-border font-black text-xs uppercase tracking-widest opacity-60 hover:opacity-100 transition-all"
              >
                <Upload size={14} className="inline mr-2" /> Importar
              </button>
            </div>
          </div>
        )}
      </main>

      <AnimatePresence>
        {isCreating && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center soe-overlay-safe bg-black/80 backdrop-blur-lg">
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="w-full max-w-md bg-[var(--card-bg)] border border-border rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-6 md:p-10 space-y-8">
                <div className="flex items-center justify-between">
                  <h2
                    className="text-2xl font-black tracking-tight"
                    style={{ color: "var(--app-fg)" }}
                  >
                    Novo Documento
                  </h2>
                  <button
                    onClick={() => {
                      setIsCreating(false);
                      setImportText("");
                    }}
                    className="p-3 rounded-lg bg-secondary/40 hover:bg-rose-500/10 text-muted-foreground hover:text-rose-500 transition-all"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="space-y-6">
                  {importText && (
                    <div className="max-h-28 overflow-auto whitespace-pre-wrap rounded-md border p-3 text-sm">
                      {importText.slice(0, 1500)}
                    </div>
                  )}
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest opacity-40 ml-2">
                      Título do Resumo
                    </label>
                    <input
                      autoFocus
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="Ex: Controle de Constitucionalidade"
                      className="w-full px-6 py-4 rounded-lg bg-secondary/40 border border-border text-sm outline-none focus:border-[var(--primary-border)] transition-all"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest opacity-40 ml-2">
                        Disciplina
                      </label>
                      <select
                        value={newDisciplineId}
                        onChange={(e) =>
                          setNewDisciplineId(e.target.value as any)
                        }
                        className="w-full px-5 py-4 rounded-lg bg-secondary/40 border border-border text-[11px] font-bold outline-none focus:border-[var(--primary-border)] appearance-none cursor-pointer"
                      >
                        <option value="">Selecionar...</option>
                        {disciplines.map((d: any) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest opacity-40 ml-2">
                        Tema Relacionado
                      </label>
                      <select
                        value={newTopicId}
                        onChange={(e) => setNewTopicId(e.target.value as any)}
                        disabled={!newDisciplineId}
                        className="w-full px-5 py-4 rounded-lg bg-secondary/40 border border-border text-[11px] font-bold outline-none focus:border-[var(--primary-border)] appearance-none disabled:opacity-20 cursor-pointer"
                      >
                        <option value="">Nenhum</option>
                        {allTopics
                          .filter(
                            (t: any) =>
                              t.disciplineId === Number(newDisciplineId),
                          )
                          .map((t: any) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="flex gap-4 pt-4">
                  <button
                    onClick={handleCreate}
                    disabled={
                      upsertNote.isPending ||
                      !newTitle.trim() ||
                      !newDisciplineId
                    }
                    className="w-full py-5 rounded-[1.5rem] bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-xs uppercase tracking-widest shadow-2xl shadow-[var(--primary-shadow)] hover:brightness-110 active:scale-[0.98] transition-all disabled:opacity-20 disabled:grayscale"
                  >
                    Criar Documento
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <input
        ref={importFileRef}
        type="file"
        accept=".pdf,.txt"
        className="hidden"
        onChange={handleImportFile}
      />
    </div>
  );
}
