import { useMemo, useState } from "react";
import { findStrategy, SAMPLE, type Rate } from "./analysis";
import { useMining } from "./context";
import { decimal, plural, signed } from "./format";
import { Avatar, Choice, Empty, ProfileName } from "./parts";

const percent = (value: number) => `${Math.round(value)}%`;

/** Parte dos posts de cada grupo que passou de 3x o normal do criador. */
function Rates({ title, list, best, overall }: { title: string; list: Rate[]; best: Rate | null; overall: number }) {
  const top = Math.max(overall, ...list.map(item => item.rate), 1);
  return <section className="ws-card" aria-label={title}>
    <h2>{title}</h2>
    {list.length ? <ul className="mn-rates">{list.map(item => <li key={item.key} className={item === best ? "is-best" : item.posts < SAMPLE ? "is-few" : undefined}
      title={`${item.label}: ${percent(item.rate)} de ${plural(item.posts, "post", "posts")} viraram virais`}>
      <span>{item.label}</span><span className="mn-bar"><i style={{ width: `${item.rate / top * 100}%` }} /></span>
      <strong>{percent(item.rate)}</strong><small>{item.posts < SAMPLE ? `só ${plural(item.posts, "post", "posts")}` : plural(item.posts, "post", "posts")}</small>
    </li>)}</ul> : <p className="mn-hint">Sem posts suficientes neste período.</p>}
  </section>;
}

export function Strategies() {
  const { profiles, posts, history, openProfile } = useMining();
  const [period, setPeriod] = useState<7 | 30 | 60>(30);
  const found = useMemo(() => findStrategy(profiles, posts, history, period), [profiles, posts, history, period]);
  const beats = (item: Rate) => `${percent(item.rate)} passaram de 3x o normal, contra ${percent(found.overall)} no geral.`;
  const ideas: [string, string][] = [
    found.bestTime && ["Horário", `${found.bestTime.label}: ${beats(found.bestTime)}`], found.bestDay && ["Dia", `${found.bestDay.label}: ${beats(found.bestDay)}`],
    found.bestLength && ["Duração", `Reels de ${found.bestLength.label.replace(/^[AM]/, letter => letter.toLowerCase())}: ${beats(found.bestLength)}`], found.bestFormat && ["Formato", `${found.bestFormat.label}: ${beats(found.bestFormat)}`],
    found.bestPace && ["Ritmo", `${found.bestPace.label}: ${plural(found.bestPace.profiles, "criador", "criadores")} nesse ritmo, com ${signed(found.bestPace.growth)} de seguidores.`],
  ].filter((idea): idea is [string, string] => !!idea);
  const highest = Math.max(1, ...found.hours.map(item => item.rate));
  const compared: [string, (group: { growth: number | null; perDay: number | null; seconds: number | null }) => string][] = [
    ["Seguidores no período", group => group.growth === null ? "—" : signed(group.growth)], ["Posts por dia", group => group.perDay === null ? "—" : decimal(group.perDay)],
    ["Duração dos Reels", group => group.seconds === null ? "—" : `${Math.round(group.seconds)} s`],
  ];
  return <>
    <div className="mn-filters">
      <Choice label="Período" value={period} options={[[7, "7 dias"], [30, "30 dias"], [60, "60 dias"]]} onChange={value => setPeriod(value)} />
      <p className="mn-hint">{plural(found.posts, "post comparado", "posts comparados")} · {percent(found.overall)} passaram de 3x o normal do criador</p>
    </div>
    {found.posts < SAMPLE ? <Empty><p>Ainda há poucos posts neste período. Minere mais vezes ou escolha um período maior.</p></Empty> : <>
      <section className="ws-card ws-stack" aria-labelledby="mn-ideas">
        <div><h2 id="mn-ideas">O que vale testar</h2><p className="mn-hint">O que os posts que mais passaram do normal têm em comum no seu nicho. É uma pista para testar, não uma garantia.</p></div>
        {ideas.length > 0 ? <dl className="mn-ideas">{ideas.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
          : <p>Nada se destacou o bastante neste período. Com mais buscas a comparação fica melhor.</p>}
      </section>
      <div className="mn-columns">
        <Rates title="Horário" list={found.times} best={found.bestTime} overall={found.overall} />
        <Rates title="Duração dos Reels" list={found.lengths} best={found.bestLength} overall={found.overall} />
        <Rates title="Dia da semana" list={found.weekdays} best={found.bestDay} overall={found.overall} />
        <Rates title="Formato" list={found.formats} best={found.bestFormat} overall={found.overall} />
      </div>
      <section className="ws-card" aria-labelledby="mn-hours">
        <h2 id="mn-hours">Virais por hora do post</h2>
        <ol className="mn-hours">{Array.from({ length: 24 }, (_, at) => {
          const item = found.hours.find(rate => rate.key === String(at));
          const text = item ? `${at}h: ${percent(item.rate)} de ${plural(item.posts, "post", "posts")} viraram virais` : `${at}h: nenhum post`;
          return <li key={at} title={text} className={item && item.posts < SAMPLE / 3 ? "is-few" : undefined}>
            <span className="sr-only">{text}</span><i style={{ height: `${(item?.rate ?? 0) / highest * 100}%` }} /><small aria-hidden="true">{at % 3 ? "" : `${at}h`}</small></li>;
        })}</ol>
        <p className="mn-hint">No horário deste computador. As barras apagadas têm menos de {SAMPLE / 3} posts.</p>
      </section>
    </>}
    <section className="ws-card ws-stack" aria-labelledby="mn-growing">
      <h2 id="mn-growing">Quem mais cresceu</h2>
      {found.growing.length ? <div className="mn-growing">
        <ol className="mn-list">{found.growing.slice(0, 8).map(item => <li key={item.profile.username}><button type="button" onClick={() => openProfile(item.profile.username)}>
          <Avatar profile={item.profile} /><span><ProfileName profile={item.profile} /><small>{decimal(item.perDay)} posts por dia</small></span>
          <strong>{signed(item.growth.percent)}<small>em {plural(item.growth.days, "dia", "dias")}</small></strong></button></li>)}</ol>
        {found.compare ? <div className="mn-table"><table>
          <thead><tr><th scope="col">No meio do grupo</th><th scope="col">{found.compare.top.size} que mais cresceram</th><th scope="col">Outros {found.compare.rest.size}</th></tr></thead>
          <tbody>{compared.map(([label, text]) => <tr key={label}><th scope="row">{label}</th><td>{text(found.compare!.top)}</td><td>{text(found.compare!.rest)}</td></tr>)}</tbody>
        </table></div> : <p className="mn-hint">Com 8 criadores ou mais, aqui aparece o que os que mais cresceram fazem de diferente.</p>}
      </div> : <p className="mn-hint">O crescimento aparece depois de leituras em dias diferentes.</p>}
    </section>
  </>;
}
