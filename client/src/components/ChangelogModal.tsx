import { toast } from "sonner";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { CHANGELOG_DATA } from "@/constants/changelog";
import { Rocket, Sparkles, ShieldCheck, Zap, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const LS_VERSION_KEY = "soe_last_seen_version";

export function ChangelogModal() {
  const [isOpen, setIsOpen] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const latestVersion = CHANGELOG_DATA[0].version;

  const rememberFocusAndOpen = useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      previousFocusRef.current = active;
    }
    setIsOpen(true);
  }, []);

  useEffect(() => {
    const lastSeen = localStorage.getItem(LS_VERSION_KEY);
    if (lastSeen !== latestVersion) {
      const timer = setTimeout(() => {
        const markSeen = () =>
          localStorage.setItem(LS_VERSION_KEY, latestVersion);
        toast.info("SOE atualizado", {
          id: "soe-whats-new",
          action: { label: "Ver novidades", onClick: rememberFocusAndOpen },
          onDismiss: markSeen,
          onAutoClose: markSeen,
        });
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [latestVersion, rememberFocusAndOpen]);

  const handleClose = () => {
    localStorage.setItem(LS_VERSION_KEY, latestVersion);
    setIsOpen(false);
  };

  const latest = CHANGELOG_DATA[0];

  // Adicionamos um listener global para abrir o modal via versão
  useEffect(() => {
    window.addEventListener("soe-open-changelog", rememberFocusAndOpen);
    return () =>
      window.removeEventListener("soe-open-changelog", rememberFocusAndOpen);
  }, [rememberFocusAndOpen]);

  return (
    <Dialog open={isOpen} onOpenChange={(o) => !o && handleClose()}>
      {/* O X nativo do DialogContent fica fora do cartão e duplicava o botão
          de fechar do cabeçalho — escondemos ele ([&>button]:hidden). */}
      <DialogContent
        className="flex max-h-[99dvh] max-w-2xl flex-col overflow-hidden rounded-[3rem] border-border/70 bg-[#0b0f1a] p-0 shadow-[0_50px_100px_-20px_rgba(0,0,0,0.7)] [&>button]:hidden"
        onCloseAutoFocus={(event) => {
          const previous = previousFocusRef.current;
          if (previous?.isConnected) {
            event.preventDefault();
            previous.focus();
          }
        }}
      >
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className="relative flex h-40 shrink-0 items-center justify-center overflow-hidden bg-gradient-to-br from-[var(--primary)]/20 to-blue-600/10">
            <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/carbon-fibre.png')] opacity-10" />
            <div className="relative z-10 text-center space-y-2">
              <div className="inline-flex items-center gap-2 px-4 py-1 rounded-full bg-secondary/40 border border-border backdrop-blur-md">
                <Rocket size={14} className="text-[var(--primary)]" />
                <span className="text-[10px] font-black uppercase tracking-[0.3em] text-white/60">
                  Atualização de Sistema
                </span>
              </div>
              <DialogTitle
                asChild
                className="text-4xl font-black tracking-tighter text-white leading-10"
              >
                <h2>Versão {latest.version}</h2>
              </DialogTitle>
            </div>

            <button
              type="button"
              aria-label="Fechar novidades"
              onClick={handleClose}
              className="absolute top-6 right-6 z-20 h-10 w-10 rounded-full bg-secondary/30 flex items-center justify-center text-muted-foreground hover:text-foreground transition-all"
            >
              <span aria-hidden="true" className="absolute inset-0" />
              <X size={20} />
            </button>
          </div>

          <div className="custom-scrollbar min-h-0 max-h-[60vh] space-y-10 overflow-y-auto p-10">
            <div className="space-y-2">
              <h3 className="text-2xl font-bold text-white/90">
                {latest.title}
              </h3>
              <DialogDescription asChild>
                <p className="text-sm text-muted-foreground font-medium">
                  Lançado em {latest.date}
                </p>
              </DialogDescription>
            </div>

            <div className="grid gap-8">
              {latest.categories.map((cat, idx) => (
                <div key={idx} className="space-y-4">
                  <div className="flex items-center gap-3">
                    <div
                      className={`p-2 rounded-xl bg-secondary/40 border border-border`}
                    >
                      {cat.type === "feature" ? (
                        <Sparkles
                          size={16}
                          className="text-[var(--accent-amber)]"
                        />
                      ) : cat.type === "fix" ? (
                        <ShieldCheck size={16} className="text-emerald-400" />
                      ) : (
                        <Zap size={16} className="text-blue-400" />
                      )}
                    </div>
                    <span className="text-xs font-black uppercase tracking-[0.2em] text-white/70">
                      {cat.title}
                    </span>
                  </div>
                  <ul className="space-y-3 pl-11">
                    {cat.items.map((item, i) => (
                      <li
                        key={i}
                        className="text-sm text-white/50 leading-relaxed relative"
                      >
                        <div className="absolute -left-5 top-2.5 w-1.5 h-1.5 rounded-full bg-secondary/60" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <div className="flex shrink-0 justify-center border-t border-border/70 bg-secondary/30 p-8">
            <button
              onClick={handleClose}
              className="px-12 h-14 rounded-2xl bg-white text-black font-black uppercase text-[10px] tracking-[0.3em] shadow-2xl hover:scale-[1.02] active:scale-95 transition-all"
            >
              Explorar Novidades
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
