import { useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import { DAY, rankSongs, type Song } from "./analysis";
import { useCovers, useMining } from "./context";
import { short, timesText } from "./format";
import { Choice, Cover, Empty } from "./parts";

type Order = "posts" | "times" | "views";
const value: Record<Order, (song: Song) => number> = { posts: song => song.posts, times: song => song.times ?? 0, views: song => song.views };

export function Songs() {
  const { posts, openPost } = useMining();
  const [period, setPeriod] = useState<7 | 30 | 90>(7);
  const [order, setOrder] = useState<Order>("posts");
  const songs = useMemo(() => rankSongs(posts.filter(post => Date.now() - post.at <= period * DAY))
    .sort((a, b) => value[order](b) - value[order](a) || b.posts - a.posts || b.views - a.views).slice(0, 60), [posts, period, order]);
  const covers = useCovers(songs.map(song => song.best.code));
  return <section className="ws-card ws-stack" aria-label="Músicas em alta">
    <div className="mn-filters">
      <Choice label="Período" value={period} options={[[7, "7 dias"], [30, "30 dias"], [90, "90 dias"]]} onChange={value => setPeriod(value)} />
      <select aria-label="Ordenar músicas por" value={order} onChange={event => setOrder(event.target.value as Order)}>
        <option value="posts">Mais usadas</option><option value="times">Mais acima do normal</option><option value="views">Mais vistas</option>
      </select>
    </div>
    {songs.length ? <div className="mn-table"><table>
      <thead><tr><th scope="col">#</th><th scope="col">Música</th><th scope="col">Posts</th><th scope="col">Criadores</th><th scope="col">Views</th>
        <th scope="col" title="Média de quantas vezes o normal do criador">Desempenho</th><th scope="col"><span className="sr-only">Abrir</span></th></tr></thead>
      <tbody>{songs.map((song, index) => <tr key={song.id}>
        <td>{index + 1}</td>
        <th scope="row"><button type="button" onClick={() => openPost(song.best)} title="Ver o melhor post com esta música">
          <span className="mn-mini"><Cover src={covers.get(song.best.code)?.thumb} kind={song.best.kind} /></span>
          <span><span className="mn-name">{song.title}</span><small>{song.artist || "Áudio original"}</small></span></button></th>
        <td>{song.posts}</td><td>{song.profiles}</td><td>{short(song.views || null)}</td><td>{song.times === null ? "—" : timesText(song.times)}</td>
        <td>{/^\d+$/.test(song.id) && <a href={`https://www.instagram.com/reels/audio/${song.id}/`} target="_blank" rel="noopener noreferrer" aria-label={`Abrir ${song.title} no Instagram`}><ExternalLink /></a>}</td>
      </tr>)}</tbody>
    </table></div> : <Empty><p>Nenhuma música nos posts deste período.</p></Empty>}
  </section>;
}
