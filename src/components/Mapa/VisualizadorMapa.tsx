import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import type {
  RotaAcessivel,
  SinalSonoro,
  ParadaOnibus,
  Obra,
  EstadoCamadas,
  Acidente,
  OnibusAoVivo,
  LocalizacaoUsuario,
  Reporte,
} from '../../types';
import './VisualizadorMapa.css';

delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

const SVG_OBRAS = '<svg class="icone-vetorial icone-vetorial--obras" width="24" height="24" aria-hidden="true" focusable="false"><use href="/icons.svg#obras"></use></svg>';

function iconeCirculo(cor: string, tamanho = 14, emoji?: string) {
  return L.divIcon({
    className: '',
    html: `<div style="
      width:${tamanho}px;height:${tamanho}px;border-radius:50%;
      background:${cor};border:2px solid #fff;
      box-shadow:0 1px 4px rgba(0,0,0,.5);
      display:flex;align-items:center;justify-content:center;font-size:${tamanho * 0.6}px;
    ">${emoji ?? ''}</div>`,
    iconSize: [tamanho, tamanho],
    iconAnchor: [tamanho / 2, tamanho / 2],
  });
}

function iconeQuadrado(cor: string, emoji: string, tamanho = 22) {
  return L.divIcon({
    className: '',
    html: `<div style="
      width:${tamanho}px;height:${tamanho}px;border-radius:4px;
      background:${cor};border:2px solid #fff;
      font-size:13px;display:flex;align-items:center;
      justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,.5);
    ">${emoji}</div>`,
    iconSize: [tamanho, tamanho],
    iconAnchor: [tamanho / 2, tamanho / 2],
  });
}

// MarkerCluster direto do Leaflet (checklist Fase 3, item 6) — chunkedLoading
// evita travar a thread principal quando o dataset de paradas (713 no total,
// filtrado a 3km) é desenhado de uma vez. Cada camada de dados (paradas,
// botoeiras, obras, acidentes, ônibus, reportes) ganha seu próprio grupo de
// cluster; usuário, destino e a linha da rota NUNCA entram aqui — continuam
// como marcador/polyline dedicados fora de refGruposCamadas (ver useEffects
// de posicaoUsuario e rota mais abaixo), então nunca são agrupados.
function criarGrupoCluster(): L.MarkerClusterGroup {
  return L.markerClusterGroup({
    chunkedLoading: true,
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    maxClusterRadius: 60,
  });
}

function formatarTempoRelativo(isoDatetime: string): string {
  const minutos = Math.max(0, Math.round((Date.now() - new Date(isoDatetime).getTime()) / 60000));
  if (minutos < 1) return 'agora mesmo';
  if (minutos < 60) return `há ${minutos} min`;
  const horas = Math.round(minutos / 60);
  if (horas < 24) return `há ${horas}h`;
  return `há ${Math.round(horas / 24)}d`;
}

const ROTULO_TIPO_REPORTE: Record<string, { cor: string; emoji: string; titulo: string }> = {
  rua_obstruida: { cor: '#ff5470', emoji: '⚠️', titulo: 'Rua obstruída' },
  botoeira_quebrada: { cor: '#ff5470', emoji: '🔇', titulo: 'Botoeira sonora — problema reportado' },
  obra: { cor: '#f5a623', emoji: SVG_OBRAS, titulo: 'Obra reportada' },
  botoeira: { cor: '#ff5470', emoji: '🔇', titulo: 'Botoeira sonora — problema reportado' },
  parada_tatil: { cor: '#ff5470', emoji: '⚠️', titulo: 'Parada com piso tátil — problema reportado' },
};

function escaparHtml(texto: string | number): string {
  return String(texto).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Botão embutido no HTML do popup (Leaflet popups são strings, não React) —
// um único listener delegado no container do mapa (ver useEffect abaixo)
// escuta cliques nele e devolve os dados via aoReportarPonto. Cobre as 3
// categorias oficiais de Reportar (Fase 3): obra, botoeira, parada_tatil.
function botaoReportarEstePonto(
  tipo: 'obra' | 'botoeira' | 'parada_tatil',
  id: string,
  nome: string,
  fonte: string,
  lat: number,
  lon: number
): string {
  return `<button class="popup-botao-reportar" data-reportar-ponto
    data-tipo="${tipo}" data-ponto-id="${escaparHtml(id)}" data-ponto-nome="${escaparHtml(nome)}"
    data-ponto-fonte="${escaparHtml(fonte)}" data-lat="${escaparHtml(lat)}" data-lon="${escaparHtml(lon)}">⚠️ Reportar este ponto</button>`;
}

interface PropsVisualizadorMapa {
  camadas: EstadoCamadas;
  paradasComTatil: ParadaOnibus[];
  sinaisSonoros: SinalSonoro[];
  obras: Obra[];
  acidentes: Acidente[];
  onibusAoVivo: OnibusAoVivo[];
  posicaoUsuario: LocalizacaoUsuario | null;
  rota: RotaAcessivel | null;
  reportes: Reporte[];
  aoReportarPonto: (dados: { tipo: 'obra' | 'botoeira' | 'parada_tatil'; pontoId: string; pontoNome: string; pontoFonte: string; lat: number; lon: number }) => void;
}

const CENTRO_POA: [number, number] = [-30.0346, -51.2177];

function assinatura(ids: (string | number)[]): string {
  return ids.join(',');
}

function desenharSeMudou(
  refUltimaAssinatura: { current: string },
  ids: (string | number)[],
  desenhar: () => void
): void {
  const sig = assinatura(ids);
  if (sig === refUltimaAssinatura.current) return;
  refUltimaAssinatura.current = sig;
  desenhar();
}

export function VisualizadorMapa({
  camadas,
  paradasComTatil,
  sinaisSonoros,
  obras,
  acidentes,
  onibusAoVivo,
  posicaoUsuario,
  rota,
  reportes,
  aoReportarPonto,
}: PropsVisualizadorMapa) {
  const refContainer = useRef<HTMLDivElement>(null);
  const refMapa = useRef<L.Map | null>(null);
  const refGruposCamadas = useRef<Record<string, L.MarkerClusterGroup>>({});
  const refMarcadorUsuario = useRef<L.Marker | null>(null);
  const refCirculoPrecisao = useRef<L.Circle | null>(null);
  const refLinhaRota = useRef<L.Polyline | null>(null);
  const refContornoRota = useRef<L.Polyline | null>(null);
  const refJaCentralizou = useRef(false);

  useEffect(() => {
    if (!refContainer.current || refMapa.current) return;

    const mapa = L.map(refContainer.current, {
      center: CENTRO_POA,
      zoom: 13,
      zoomControl: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(mapa);

    L.control.zoom({ position: 'topleft', zoomInTitle: 'Aumentar zoom', zoomOutTitle: 'Diminuir zoom' }).addTo(mapa);

    refGruposCamadas.current = {
      paradas: criarGrupoCluster().addTo(mapa),
      botoneiras: criarGrupoCluster().addTo(mapa),
      obras: criarGrupoCluster().addTo(mapa),
      acidentes: criarGrupoCluster().addTo(mapa),
      onibus: criarGrupoCluster().addTo(mapa),
      reportes: criarGrupoCluster().addTo(mapa),
    };
    refMapa.current = mapa;
    // A barra responsiva pode redimensionar o mapa sem resize da janela.
    const observadorTamanho = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      mapa.invalidateSize({ animate: false, debounceMoveend: true });
    });
    observadorTamanho?.observe(refContainer.current);

    return () => {
      observadorTamanho?.disconnect();
      mapa.remove();
      refMapa.current = null;
    };
  }, []);

  // Um único listener delegado no container do mapa pros botões "Reportar
  // este ponto" embutidos nos popups (que são HTML puro do Leaflet, não
  // React) — evita ter que religar um listener a cada popup aberto/fechado.
  const refAoReportarPonto = useRef(aoReportarPonto);
  useEffect(() => {
    refAoReportarPonto.current = aoReportarPonto;
  }, [aoReportarPonto]);

  useEffect(() => {
    const container = refMapa.current?.getContainer();
    if (!container) return;
    const lidarComClique = (e: MouseEvent) => {
      const alvo = (e.target as HTMLElement).closest<HTMLElement>('[data-reportar-ponto]');
      if (!alvo) return;
      const { tipo, pontoId, pontoNome, pontoFonte, lat, lon } = alvo.dataset;
      if (!tipo || !pontoId || lat === undefined || lon === undefined) return;
      refAoReportarPonto.current({
        tipo: tipo as 'obra' | 'botoeira' | 'parada_tatil',
        pontoId,
        pontoNome: pontoNome ?? '',
        pontoFonte: pontoFonte ?? '',
        lat: parseFloat(lat),
        lon: parseFloat(lon),
      });
    };
    container.addEventListener('click', lidarComClique);
    return () => container.removeEventListener('click', lidarComClique);
  }, []);

  useEffect(() => {
    const mapa = refMapa.current;
    const grupos = refGruposCamadas.current;
    if (!mapa) return;
    (Object.keys(camadas) as Array<keyof typeof camadas>).forEach((chave) => {
      if (!grupos[chave]) return;
      if (camadas[chave]) mapa.addLayer(grupos[chave]);
      else mapa.removeLayer(grupos[chave]);
    });
  }, [camadas]);

  const refAssinaturaParadas = useRef('');
  const refAssinaturaBotoneiras = useRef('');
  const refAssinaturaObras = useRef('');
  const refAssinaturaAcidentes = useRef('');
  const refAssinaturaOnibus = useRef('');
  const refAssinaturaReportes = useRef('');
  useEffect(() => {
    const g = refGruposCamadas.current.paradas;
    if (!g) return;
    if (!camadas.paradas) {
      g.clearLayers();
      refAssinaturaParadas.current = '';
      return;
    }
    desenharSeMudou(refAssinaturaParadas, paradasComTatil.map((p) => p.idParada), () => {
      g.clearLayers();
      paradasComTatil.forEach((parada) => {
        const textoFonte = parada.fontePisoTatil === 'eptc' ? 'confirmado pela EPTC (planilha oficial)' : 'indicado no OpenStreetMap';
        L.marker([parada.latParada, parada.lonParada], { icon: iconeCirculo('#2fd992', 16, '🟢') })
          .bindPopup(
            `<strong>${escaparHtml(parada.nomeParada)}</strong><br/>
            <small>Parada com piso tátil #${escaparHtml(parada.idParada)} · ${textoFonte}</small>` +
              botaoReportarEstePonto('parada_tatil', parada.idParada, parada.nomeParada, parada.fontePisoTatil ?? 'osm', parada.latParada, parada.lonParada)
          )
          .addTo(g);
      });
    });
  }, [paradasComTatil, camadas.paradas]);

  useEffect(() => {
    const g = refGruposCamadas.current.botoneiras;
    if (!g) return;
    if (!camadas.botoneiras) {
      g.clearLayers();
      refAssinaturaBotoneiras.current = '';
      return;
    }
    desenharSeMudou(refAssinaturaBotoneiras, sinaisSonoros.map((s) => s.id), () => {
      g.clearLayers();
      sinaisSonoros.forEach((sinal) => {
        const fonteTxt = sinal.fonte === 'eptc' ? 'confirmado pela EPTC (planilha oficial)' : 'indicado no OpenStreetMap';
        L.marker([sinal.lat, sinal.lon], { icon: iconeCirculo('#4cc9f0', 16, '🔊') })
          .bindPopup(
            `<strong>Botoeira sonora</strong>${sinal.nome ? `<br/>${escaparHtml(sinal.nome)}` : ''}<br/><small>${fonteTxt}</small>` +
              botaoReportarEstePonto('botoeira', sinal.id, sinal.nome ?? 'Botoeira sonora', sinal.fonte ?? 'osm', sinal.lat, sinal.lon)
          )
          .addTo(g);
      });
    });
  }, [sinaisSonoros, camadas.botoneiras]);

  useEffect(() => {
    const g = refGruposCamadas.current.obras;
    if (!g) return;
    if (!camadas.obras) {
      g.clearLayers();
      refAssinaturaObras.current = '';
      return;
    }
    desenharSeMudou(refAssinaturaObras, obras.map((o) => o.id), () => {
      g.clearLayers();
      obras.forEach((obra) => {
        const textoFonte = obra.fonte === 'smoi' ? 'obra oficial — SMOI (Secretaria Municipal de Obras)' : 'indicado no OpenStreetMap';
        const linhaEndereco = obra.endereco ? `<br/>${escaparHtml(obra.endereco)}` : '';
        L.marker([obra.lat, obra.lon], { icon: iconeQuadrado('transparent', SVG_OBRAS, 28) })
          .bindPopup(
            `<strong>Obra em execução</strong><br/>${escaparHtml(obra.nome ?? obra.tipo)}${linhaEndereco}<br/><small>${textoFonte}</small>` +
              botaoReportarEstePonto('obra', obra.id, obra.nome ?? obra.tipo, obra.fonte ?? 'osm', obra.lat, obra.lon)
          )
          .addTo(g);
      });
    });
  }, [obras, camadas.obras]);

  // Reportes da comunidade não têm toggle de visibilidade — são alertas
  // ativos, não uma camada estética que a pessoa liga/desliga por gosto.
  useEffect(() => {
    const g = refGruposCamadas.current.reportes;
    if (!g) return;
    desenharSeMudou(refAssinaturaReportes, reportes.map((r) => r.id), () => {
      g.clearLayers();
      reportes.forEach((rep) => {
        const info = ROTULO_TIPO_REPORTE[rep.tipo];
        const tempoAtras = formatarTempoRelativo(rep.criadoEm);
        const descricao = rep.descricao ? `<br/>${escaparHtml(rep.descricao)}` : '';
        L.marker([rep.lat, rep.lon], { icon: iconeCirculo(info.cor, 24, info.emoji) })
          .bindPopup(
            `<strong>${info.titulo}</strong>${descricao}<br/><small>reportado por ${escaparHtml(rep.usuarioNome)} · ${tempoAtras}</small>`
          )
          .addTo(g);
      });
    });
  }, [reportes]);

  useEffect(() => {
    const g = refGruposCamadas.current.acidentes;
    if (!g) return;
    if (!camadas.acidentes) {
      g.clearLayers();
      refAssinaturaAcidentes.current = '';
      return;
    }
    desenharSeMudou(refAssinaturaAcidentes, acidentes.map((a) => a.id), () => {
      g.clearLayers();
      const mapaCores = { leve: '#facc15', grave: '#f5a623', fatal: '#ff5470' };
      acidentes.forEach((a) => {
        L.marker([a.lat, a.lon], { icon: iconeCirculo(mapaCores[a.gravidade], 12) })
          .bindPopup(`<strong>Acidente ${escaparHtml(a.gravidade)}</strong><br/>${escaparHtml(a.data)}<br/>${escaparHtml(a.descricao ?? '')}`)
          .addTo(g);
      });
    });
  }, [acidentes, camadas.acidentes]);

  useEffect(() => {
    const g = refGruposCamadas.current.onibus;
    if (!g) return;
    if (!camadas.onibus) {
      g.clearLayers();
      refAssinaturaOnibus.current = '';
      return;
    }
    desenharSeMudou(refAssinaturaOnibus, onibusAoVivo.map((b) => `${b.idVeiculo}:${b.lat.toFixed(5)},${b.lon.toFixed(5)}`), () => {
      g.clearLayers();
      onibusAoVivo.forEach((b) => {
        L.marker([b.lat, b.lon], { icon: iconeQuadrado('#4cc9f0', '🚌') })
          .bindPopup(`<strong>Linha ${escaparHtml(b.linha)}</strong><br/>Veículo: ${escaparHtml(b.idVeiculo)}`)
          .addTo(g);
      });
    });
  }, [onibusAoVivo, camadas.onibus]);

  useEffect(() => {
    const mapa = refMapa.current;
    if (!mapa || !posicaoUsuario) return;
    const latLon: [number, number] = [posicaoUsuario.lat, posicaoUsuario.lon];

    const iconeUsuario = L.divIcon({
      className: 'marcador-usuario',
      html: `<div style="
        width:18px;height:18px;border-radius:50%;
        background:#4cc9f0;border:3px solid #fff;
        box-shadow:0 0 0 4px rgba(76,201,240,0.3);
      "></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });

    if (refMarcadorUsuario.current) {
      refMarcadorUsuario.current.setLatLng(latLon);
    } else {
      refMarcadorUsuario.current = L.marker(latLon, { icon: iconeUsuario, zIndexOffset: 999 })
        .bindPopup('Você está aqui')
        .addTo(mapa);
    }

    if (posicaoUsuario.precisao) {
      if (refCirculoPrecisao.current) {
        refCirculoPrecisao.current.setLatLng(latLon).setRadius(posicaoUsuario.precisao);
      } else {
        refCirculoPrecisao.current = L.circle(latLon, {
          radius: posicaoUsuario.precisao,
          color: '#4cc9f0',
          weight: 1,
          fillOpacity: 0.08,
        }).addTo(mapa);
      }
    }

    if (!refJaCentralizou.current) {
      mapa.setView(latLon, 16);
      refJaCentralizou.current = true;
    }
  }, [posicaoUsuario]);

  useEffect(() => {
    const mapa = refMapa.current;
    if (!mapa) return;

    if (refLinhaRota.current) {
      mapa.removeLayer(refLinhaRota.current);
      refLinhaRota.current = null;
    }
    if (refContornoRota.current) {
      mapa.removeLayer(refContornoRota.current);
      refContornoRota.current = null;
    }
    if (!rota) return;

    // Contorno claro por baixo da linha colorida — sem isso, qualquer cor de
    // rota "some" um pouco em cima do mapa escuro. É a mesma técnica que
    // Google Maps/Waze usam pra rota ficar visível em qualquer fundo.
    refContornoRota.current = L.polyline(rota.coordenadas, {
      color: '#ffffff',
      weight: 9,
      opacity: 0.55,
      className: 'linha-rota-contorno',
    }).addTo(mapa);

    refLinhaRota.current = L.polyline(rota.coordenadas, {
      color: '#39ff9d',
      weight: 6,
      opacity: 1,
      className: 'linha-rota',
    }).addTo(mapa);
    mapa.fitBounds(refLinhaRota.current.getBounds(), { padding: [40, 40] });
  }, [rota]);

  return (
    <div
      ref={refContainer}
      className="visualizador-mapa"
      role="application"
      aria-label="Mapa interativo de Porto Alegre. Para navegação por leitor de tela, use a lista de pontos próximos e os alertas de proximidade em vez do mapa visual."
    />
  );
}
