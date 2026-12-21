const PROBE_OFFER = [
  'v=0',
  'o=- 4611731400430051334 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=extmap-allow-mixed',
  'a=group:BUNDLE 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 98 102 104 106',
  'c=IN IP4 0.0.0.0',
  'a=rtcp:9 IN IP4 0.0.0.0',
  'a=ice-ufrag:abcd',
  'a=ice-pwd:0123456789abcdef0123456789abcdef',
  'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
  'a=setup:actpass',
  'a=mid:0',
  'a=recvonly',
  'a=rtcp-mux',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:98 VP9/90000',
  'a=rtpmap:102 H264/90000',
  'a=fmtp:102 packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1',
  'a=rtpmap:104 H265/90000',
  'a=rtpmap:106 AV1/90000',
  ''
].join('\r\n')

/** True when the answer keeps the video m-line on a real port and not inactive. */
function videoIsActive(answer: string): boolean {
  const [session, ...media] = answer.split(/(?=^m=)/m)
  const direction = /^a=(sendonly|recvonly|sendrecv|inactive)\r?$/m
  return media.some((section) => {
    const port = /^m=video\s+(\d+)/.exec(section)?.[1]
    if (!port || Number(port) === 0) return false
    const mode = direction.exec(section)?.[1] ?? direction.exec(session)?.[1] ?? 'sendrecv'
    return mode === 'sendonly' || mode === 'sendrecv'
  })
}

export async function probeWhepSignaling(url: string, signal?: AbortSignal): Promise<boolean> {
  let resourceUrl: URL | undefined
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp', Accept: 'application/sdp' },
      body: PROBE_OFFER,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(4_000)])
        : AbortSignal.timeout(4_000)
    })

    if (!response.ok) return false
    const location = response.headers.get('Location')
    if (location) {
      const candidate = new URL(location, response.url || url)
      if (candidate.origin === new URL(response.url || url).origin) resourceUrl = candidate
    }
    return videoIsActive(await response.text())
  } catch {
    return false
  } finally {
    if (resourceUrl) {
      await fetch(resourceUrl, { method: 'DELETE', signal: AbortSignal.timeout(3_000) }).catch(
        () => undefined
      )
    }
  }
}
