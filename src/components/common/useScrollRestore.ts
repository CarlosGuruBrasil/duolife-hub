'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { usePathname } from 'next/navigation';

const PREFIXO = 'scroll:';
const TENTATIVAS_MAX = 40; // ~4 s esperando o conteúdo carregar (listas buscam os dados depois de montar)

/** Chave da tela: caminho + filtros (query string), para cada filtro lembrar a sua posição. */
export function chaveDaTela(pathname: string, search: string): string {
  return `${PREFIXO}${pathname}${search}`;
}

/**
 * O conteúdo do painel rola dentro de um contêiner (não na janela), então o navegador não restaura a posição
 * ao voltar. Este hook guarda a rolagem de cada tela e, ao voltar/avançar, devolve o usuário para onde estava;
 * ao abrir uma tela nova, começa no topo.
 */
export function useScrollRestore(ref: RefObject<HTMLElement | null>) {
  const pathname = usePathname();
  const viaHistorico = useRef(false);
  const chaveAtual = useRef('');

  // Marca navegações de voltar/avançar (popstate acontece antes de o pathname mudar).
  useEffect(() => {
    const aoNavegar = () => { viaHistorico.current = true; };
    window.addEventListener('popstate', aoNavegar);
    return () => window.removeEventListener('popstate', aoNavegar);
  }, []);

  // Guarda a posição da tela atual enquanto o usuário rola.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let quadro = 0;
    let alturaAnterior = el.scrollHeight;
    const salvar = () => {
      // Conteúdo que encolhe (troca de tela) faz o navegador ajustar a rolagem sozinho: não é o usuário, não grava.
      const altura = el.scrollHeight;
      const encolheu = altura < alturaAnterior;
      alturaAnterior = altura;
      if (encolheu) return;
      cancelAnimationFrame(quadro);
      quadro = requestAnimationFrame(() => {
        if (chaveAtual.current) {
          try { sessionStorage.setItem(chaveAtual.current, String(el.scrollTop)); } catch { /* storage cheio/bloqueado */ }
        }
      });
    };
    el.addEventListener('scroll', salvar, { passive: true });
    return () => { el.removeEventListener('scroll', salvar); cancelAnimationFrame(quadro); };
  }, [ref]);

  // A cada troca de tela: restaura (voltar/avançar) ou zera (tela nova).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chave = chaveDaTela(pathname, window.location.search);
    chaveAtual.current = '';
    const voltando = viaHistorico.current;
    viaHistorico.current = false;

    if (!voltando) {
      el.scrollTop = 0;
      chaveAtual.current = chave;
      return;
    }
    let alvo = 0;
    try { alvo = Number(sessionStorage.getItem(chave)) || 0; } catch { alvo = 0; }
    if (alvo <= 0) { el.scrollTop = 0; chaveAtual.current = chave; return; }

    // O conteúdo pode chegar depois (fetch): tenta até a página ter altura suficiente.
    let tentativas = 0;
    const timer = setInterval(() => {
      tentativas += 1;
      el.scrollTop = alvo;
      const chegou = Math.abs(el.scrollTop - alvo) < 2;
      if (chegou || tentativas >= TENTATIVAS_MAX) {
        clearInterval(timer);
        chaveAtual.current = chave;
      }
    }, 100);
    return () => clearInterval(timer);
  }, [pathname, ref]);
}
