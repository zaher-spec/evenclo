// lib/meta/creatives.js
// Creative pipeline: pull media from a GCS URL (public or signed), push to Meta,
// and assemble an ad creative (object_story_spec). Decoupled from the GCS SDK —
// pass a fetchable URL from evenclo's existing media helper.
import { metaFetch } from './client.js';
import { upsertCreatives } from './mirror-db.js';

// Upload an image by fetching its bytes and posting to /adimages → image_hash.
export async function uploadImageFromUrl(adAccountId, token, imageUrl) {
  const resp = await fetch(imageUrl);
  if (!resp.ok) throw new Error(`fetch image failed: HTTP ${resp.status}`);
  const b64 = Buffer.from(await resp.arrayBuffer()).toString('base64');
  const { data } = await metaFetch(`${adAccountId}/adimages`, {
    method: 'POST', accessToken: token, body: { bytes: b64 },
  });
  const images = data && data.images;
  const first = images && Object.values(images)[0];
  if (!first || !first.hash) throw new Error('adimages: no hash returned');
  return { hash: first.hash, url: first.url };
}

// Upload a video by URL (Meta fetches it), then poll until processing is ready.
export async function uploadVideoFromUrl(adAccountId, token, videoUrl, { pollMs = 3000, maxPolls = 40 } = {}) {
  const { data } = await metaFetch(`${adAccountId}/advideos`, {
    method: 'POST', accessToken: token, body: { file_url: videoUrl },
  });
  const videoId = data && data.id;
  if (!videoId) throw new Error('advideos: no id returned');

  for (let i = 0; i < maxPolls; i += 1) {
    const { data: st } = await metaFetch(`${videoId}`, { accessToken: token, query: { fields: 'status' } });
    const phase = st && st.status && st.status.video_status;
    if (phase === 'ready') return { videoId };
    if (phase === 'error') throw new Error('advideos: processing error');
    await new Promise((r) => setTimeout(r, pollMs));
  }
  throw new Error('advideos: processing timed out');
}

// Build object_story_spec + create the ad creative. Page/IG default to the
// connection's assets when not supplied by the caller.
export async function createCreative(db, tenantId, token, adAccountId, spec) {
  const objectStorySpec = { page_id: spec.pageId };
  if (spec.igActorId) objectStorySpec.instagram_actor_id = spec.igActorId;

  if (spec.videoId) {
    objectStorySpec.video_data = {
      video_id: spec.videoId,
      message: spec.message,
      image_url: spec.thumbnailUrl,
      call_to_action: spec.cta
        ? { type: spec.cta, value: { link: spec.link } }
        : undefined,
    };
  } else {
    const linkData = { message: spec.message, link: spec.link };
    if (spec.name) linkData.name = spec.name;
    if (spec.description) linkData.description = spec.description;
    if (spec.cta) linkData.call_to_action = { type: spec.cta, value: { link: spec.link } };
    if (spec.imageHash) linkData.image_hash = spec.imageHash;
    else if (spec.imageUrl) linkData.picture = spec.imageUrl;
    objectStorySpec.link_data = linkData;
  }

  const { data } = await metaFetch(`${adAccountId}/adcreatives`, {
    method: 'POST',
    accessToken: token,
    body: {
      name: spec.creativeName || spec.name || 'evenclo creative',
      object_story_spec: objectStorySpec,
    },
  });
  if (!data || !data.id) throw new Error('adcreatives: no id returned');

  // Mirror the new creative.
  const { data: full } = await metaFetch(data.id, {
    accessToken: token,
    query: { fields: 'id,name,object_story_spec,image_hash,image_url,video_id,thumbnail_url' },
  });
  await upsertCreatives(db, tenantId, [full || { id: data.id }]);

  return { creativeId: data.id, objectStorySpec };
}
