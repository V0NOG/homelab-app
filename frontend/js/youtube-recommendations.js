(() => {
  const common = new Set(('all and any are but can did does for get got has had let may new nor not one our out per put see she the too two use was way who why yes yet you about after again also another because been before being best both could documentary explained every first from have here how into just latest like made make more most much must news next only other over really reason reasons should some than that their them then there these they thing things this those through time today truly very video videos want watch what when where which while will with would year your youtube').split(' '));

  function words(title) {
    return [...new Set((String(title || '').normalize('NFKD').toLowerCase()
      .replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || [])
      .filter(word => word.length >= 3 && !common.has(word) && !/^\d+$/.test(word))
      .map(word => word.length > 5 ? word.replace(/(?:ies|s)$/, ending => ending === 'ies' ? 'y' : '') : word))];
  }

  function query(title) {
    return (String(title || '').match(/[\p{L}\p{N}]+/gu) || [])
      .filter(word => words(word).length).slice(0, 8).join(' ').slice(0, 160);
  }

  function engaged(item) {
    const duration = Number(item.duration || 0);
    const minimum = duration > 0 ? Math.min(45, duration * .35) : 30;
    return item.completed || Number(item.position || 0) >= minimum;
  }

  function interests(history) {
    return history.slice(0, 15).map((item, index) => {
      const seconds = Number(item.position || 0);
      const duration = Number(item.duration || 0);
      const engagement = item.completed ? 1 : duration > 0 ? Math.min(1, seconds / Math.min(duration, 180)) : seconds > 0 ? 0.55 : 0.3;
      return { item, weight: (0.18 + 0.82 * engagement) / (1 + index * 0.12) };
    }).filter(({ item }) => engaged(item)).sort((a, b) => b.weight - a.weight);
  }

  function seeds(history, unwatched = false) {
    const chosen = [];
    for (const { item } of (unwatched ? history.map(item => ({ item })) : interests(history))) {
      const terms = words(item.title);
      if (!terms.length || chosen.some(seed =>
        (seed.channel_id && seed.channel_id === item.channel_id) ||
        words(seed.title).filter(word => terms.includes(word)).length >= 2)) continue;
      chosen.push(item);
      if (chosen.length === 2) break;
    }
    return chosen;
  }

  function subscriptionChannels(follows, history, limit, day = Math.floor(Date.now() / 86400000)) {
    const ids = follows.map(row => row.id);
    if (ids.length <= limit) return ids;
    const preferred = [...new Set(interests(history).map(({ item }) => item.channel_id))]
      .filter(id => ids.includes(id)).slice(0, Math.floor(limit / 2));
    const remaining = ids.filter(id => !preferred.includes(id));
    const offset = day % remaining.length;
    return [...preferred, ...remaining.slice(offset), ...remaining.slice(0, offset)].slice(0, limit);
  }

  function titleSignature(item) {
    const title = String(item.title || '');
    return { terms: words(title), numbers: (title.match(/\d+/g) || []).join(' ') };
  }

  function sameTitle(a, b) {
    if (!a.terms.length || a.numbers !== b.numbers) return false;
    const overlap = a.terms.filter(word => b.terms.includes(word)).length;
    const longer = Math.max(a.terms.length, b.terms.length);
    const shorter = Math.min(a.terms.length, b.terms.length);
    return overlap === longer || (shorter >= 5 && overlap === shorter && longer - shorter === 1);
  }

  function videoFormat(item) {
    const text = (item.title || '') + ' ' + (item.channel || '');
    if (/\b(gameplay|walkthrough|faction update|let.s play)\b/i.test(text)) return 'game';
    if (/\b(movieclips|movie clips?|official trailer|movie scene|film scene)\b/i.test(text)) return 'film-clip';
    return '';
  }

  const relatedTopics = [
    [/\b(computers?|pc build|homelab|servers?|linux|nas|gpus?|processors?|networking)\b/i, 'computers and homelab'],
    [/\b(technology|tech|smartphones?|electronics|microcontrollers?|software|arduino)\b/i, 'technology and electronics'],
    [/\b(engineering|machining|cnc|fabrication|robotics|welding|mechanical|3d printing|shipbuilding|boatbuilding)\b/i, 'engineering and fabrication'],
    [/\b(home design|interior design|architecture|renovation|remodel|house design|woodworking|furniture design)\b/i, 'home design and renovation'],
  ];

  function topicQuery(title) {
    return relatedTopics.find(([pattern]) => pattern.test(title || ''))?.[1] || '';
  }

  function rank({ current, history = [], follows = [], subscriptionSeeds = [], signals = [], candidates = [], limit = 10, excluded = [], dismissed = [] }) {
    const watched = new Set([...history.map(row => row.id), ...excluded.map(row => row.id), ...dismissed]);
    const channels = new Set(follows.map(row => row.id));
    const seenTitles = [...history, ...excluded, ...(current ? [current] : [])].map(titleSignature);
    const signatures = new Map();
    const pool = [...new Map(candidates.filter(row => /^[\w-]{11}$/.test(row?.id) && row.title)
      .map(row => [row.id, row])).values()].filter(row => {
        if (row.id === current?.id || watched.has(row.id)) return false;
        const signature = titleSignature(row);
        if (seenTitles.some(seen => sameTitle(seen, signature))) return false;
        signatures.set(row.id, signature);
        return true;
      });
    const terms = new Map(pool.map(row => [row.id, signatures.get(row.id).terms]));
    const frequency = new Map();
    for (const row of terms.values()) {
      for (const word of row) frequency.set(word, (frequency.get(word) || 0) + 1);
    }
    const profile = interests(history).filter(entry => entry.item.id !== current?.id).map(entry =>
      ({ ...entry, terms: words(entry.item.title) }));
    const subscribedTopics = subscriptionSeeds.map(item => ({ item, terms: words(item.title) }));
    const behaviors = signals.slice(0, 20).map((signal, index) => ({
      ...signal, terms: words(signal.title), genre: topicQuery(signal.title),
      weight: (signal.action === 'queue' ? 1 : .65) * (1 + Math.log2(Math.max(1, signal.count || 1))) / (1 + index * .15),
    }));
    const currentTerms = words(current?.title);
    const currentTopic = topicQuery(current?.title);
    const focus = [...String(current?.title || '').matchAll(/\b(?:this|that|these)\s+([\p{L}]+)/giu)]
      .flatMap(match => words(match[1]));

    function similarity(item, itemTerms, candidate, candidateTerms) {
      const shared = itemTerms.filter(word => candidateTerms.includes(word));
      const channel = Boolean(item.channel_id && item.channel_id === candidate.channel_id);
      const specific = shared.some(word => word.length >= 6 && frequency.get(word) <= Math.max(3, pool.length * 0.3));
      const candidateFormat = videoFormat(candidate);
      const sameFormat = !candidateFormat || candidateFormat === videoFormat(item);
      const topic = sameFormat && (shared.length >= 2 || specific && (itemTerms.length <= 3 || channel ||
        (current === item && shared.some(word => word.length >= 8))));
      const overlap = shared.reduce((sum, word) => sum + 1 + Math.log((pool.length + 1) / (frequency.get(word) + 1)), 0);
      const format = item.duration > 0 && candidate.duration > 0 && (item.duration <= 90) !== (candidate.duration <= 90);
      return { topic, channel, format, score: topic ? 5 + overlap / Math.sqrt(Math.max(1, itemTerms.length)) : 0 };
    }

    const ageDays = row => {
      const upload = String(row.upload_date || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
      const published = Date.parse(row.published_at) || Number(row.published_at_estimate) * 1000 || Date.parse(upload);
      return published > 0 ? Math.max(0, (Date.now() - published) / 86400000) : Infinity;
    };
    const freshness = row => {
      const age = ageDays(row);
      return age <= 7 ? 3 : age <= 30 ? 2 : age <= 90 ? 1 : 0;
    };
    const ranked = [];
    for (const row of pool) {
      const rowTerms = terms.get(row.id);
      const followed = channels.has(row.channel_id);
      const genre = topicQuery(row.title);
      const affinity = profile.map(({ item, weight, terms: interestTerms }) => {
        const match = similarity(item, interestTerms, row, rowTerms);
        if (match.topic) return weight * (match.score + (match.channel && !match.format ? 2.8 : 0));
        return !current && genre && !match.format && videoFormat(item) === videoFormat(row) &&
          topicQuery(item.title) === genre ? weight * 8 : 0;
      }).sort((a, b) => b - a);
      const preference = (affinity[0] || 0) + (affinity[1] || 0) * 0.25;
      if (current) {
        const match = similarity(current, currentTerms, row, rowTerms);
        const sameTopic = currentTopic && currentTopic === topicQuery(row.title) &&
          videoFormat(current) === videoFormat(row) && !match.format;
        if (!match.topic && !sameTopic) continue;
        const focusBonus = focus.some(word => rowTerms.includes(word)) ? 3 : 0;
        const relevance = match.topic ? match.score * 2 : 9;
        ranked.push({ row, score: relevance + focusBonus -
          (match.format ? 2 : 0) + Math.min(5, preference * .5) + (followed ? 8 : 0) });
      } else {
        const similarCreator = Math.max(0, ...subscribedTopics.map(({ item, terms: topic }) =>
          item.id === row.id ? 0 : similarity(item, topic, row, rowTerms).score));
        const behavior = Math.max(0, ...behaviors.map(signal => {
          const shared = signal.terms.filter(word => rowTerms.includes(word));
          const sameChannel = signal.channel_id && signal.channel_id === row.channel_id;
          const matches = shared.length >= 2 || (genre && signal.genre === genre) || sameChannel;
          return matches ? Math.min(8, signal.weight * (sameChannel ? 6 : 5)) : 0;
        }));
        if (!followed && !preference && !similarCreator && !behavior) continue;
        const score = preference + behavior + similarCreator * 0.65 + (followed ? 18 : 0);
        if (followed || score >= 3) ranked.push({ row, score, freshness: freshness(row) });
      }
    }

    const result = [];
    const counts = new Map();
    let subscribedCount = 0;
    while (ranked.length && result.length < limit) {
      const preferSubscribed = subscribedCount < Math.ceil((result.length + 1) * .70);
      ranked.sort((a, b) => {
        if (!current) {
          const priority = Number(channels.has(b.row.channel_id) === preferSubscribed) -
            Number(channels.has(a.row.channel_id) === preferSubscribed);
          if (priority) return priority;
          if (b.freshness !== a.freshness) return b.freshness - a.freshness;
          if (channels.has(a.row.channel_id) && channels.has(b.row.channel_id)) {
            const spread = (counts.get(a.row.channel_id) || 0) - (counts.get(b.row.channel_id) || 0);
            if (spread) return spread;
          }
        }
        const penalty = entry => {
          const channel = entry.row.channel_id;
          if (!channel) return 0;
          const repeats = counts.get(channel) || 0;
          if (!current) return repeats * 2.8;
          return repeats * 9 + (channel === current.channel_id ? 4 : 0);
        };
        return (b.score - penalty(b)) - (a.score - penalty(a));
      });
      const { row } = ranked.shift();
      const signature = signatures.get(row.id);
      if (seenTitles.some(seen => sameTitle(seen, signature))) continue;
      seenTitles.push(signature);
      result.push(row);
      if (channels.has(row.channel_id)) subscribedCount++;
      if (row.channel_id) counts.set(row.channel_id, (counts.get(row.channel_id) || 0) + 1);
    }
    if (current && result.length < limit) {
      return [...result, ...rank({
        history, follows, subscriptionSeeds, signals, excluded: [...excluded, current, ...result],
        candidates: pool, limit: limit - result.length,
      })];
    }
    return result;
  }

  const recommendations = { query, topicQuery, seeds, rank, subscriptionChannels };
  if (typeof module !== 'undefined') module.exports = recommendations;
  else window.PiMediaYouTubeRecommendations = recommendations;
})();
