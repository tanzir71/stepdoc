import { WorkerEntrypoint } from 'cloudflare:workers'
// Test-only replacement of the native Email Service binding. Delivery stays in
// memory at the loopback fixture; no code is logged or sent to a live service.
export class Mail extends WorkerEntrypoint {
  async send(message) {
    const response = await fetch(this.env.MAIL_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.env.MAIL_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(message),
      redirect: 'manual',
    })
    if (!response.ok) throw new Error('Local email delivery unavailable')
    return { messageId: 'local-delivery' }
  }
}
export default {
  fetch() {
    return new Response(null, { status: 404 })
  },
}
