import assert from "node:assert/strict"
import test from "node:test"
import { setup } from "./opencode2.mjs"
import { _internal as codearts } from "./index.mjs"

// Exercise the SDK fetch registered by the bridge, with the host's credential
// store shared across setups as it would be across a restart.
async function host(storage, handle) {
  let active = "A", sdk
  const ctx = {
    storage,
    integration: { connection: {
      active: async () => ({ type: "credential", id: active }),
      resolve: async ({ id }) => ({ type: "oauth", access: id, refresh: id }),
    } },
    provider: { transform: async () => {}, reload: async () => {} },
    aisdk: { hook: async (_, hook) => { sdk = hook } },
  }
  await setup(ctx, { plugin: async ({ client }) => ({
    config: cfg => { cfg.provider.codearts = { npm: "@ai-sdk/openai-compatible" } },
    auth: {
      provider: "codearts",
      loader: async getAuth => ({
        fetch: async () => new Response(await handle(client, getAuth)),
      }),
    },
  }) })
  const options = {}
  await sdk({ options })
  return {
    select: id => { active = id },
    chat: async () => (await options.fetch("https://example.invalid/chat")).text(),
  }
}

test("a renewal finishing after an account switch reads and writes the original connection", async () => {
  const records = new Map()
  const started = Promise.withResolvers(), resume = Promise.withResolvers()
  const h = await host(records, async (client, getAuth) => {
    const auth = await getAuth()
    if (auth.refresh === "A") {
      started.resolve()
      await resume.promise
      await client.auth.set({ path: { id: "codearts" }, body: { ...auth, refresh: "renewed-A" } })
    }
    return (await getAuth()).refresh
  })
  const first = h.chat()
  await started.promise
  h.select("B")
  assert.equal(await h.chat(), "B")
  resume.resolve()
  assert.equal(await first, "renewed-A")
  assert.equal(await h.chat(), "B")
  h.select("A")
  assert.equal(await h.chat(), "renewed-A")
})

test("a failed storage write is retried and the rotated token survives a restart", async () => {
  const records = new Map()
  let attempts = 0
  const storage = {
    get: key => records.get(key),
    set(key, value) {
      if (++attempts === 1) throw new Error("temporary storage failure")
      records.set(key, value)
    },
  }
  const h = await host(storage, async (client, getAuth) => {
    await codearts.persistCredential(client, await getAuth(), { refresh_token: "renewed-A" })
    return (await getAuth()).refresh
  })
  assert.equal(await h.chat(), "renewed-A")
  assert.equal(attempts, 2)
  const restarted = await host(storage, async (_, getAuth) => (await getAuth()).refresh)
  assert.equal(await restarted.chat(), "renewed-A")
})
