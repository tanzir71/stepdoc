import assert from 'node:assert/strict'
import { guideSchema } from '@stepdoc/schema'
import { HttpAdapter } from '@stepdoc/storage/http'
import { phpFixture } from './php-fixture'
import { updateGuideSet } from '../../apps/app/src/bulk'
import { EditorController } from '../../apps/app/src/editor/controller'
import { duplicateStep } from '../../apps/app/src/editor/model'

const fixture = await phpFixture()
const adapter = await HttpAdapter.open(fixture.server.api, {
  auth: { kind: 'bearer', token: () => fixture.owner.token },
})
try {
  for (const explicit of [false, true]) {
    const guide = await adapter.createGuide(
      guideSchema.parse({
        schema: 'stepdoc/guide@1',
        id: explicit ? 'private-explicit' : 'private-absent',
        title: 'Private original',
        version: 1,
        createdAt: '2026-11-30T00:00:00Z',
        updatedAt: '2026-11-30T00:00:00Z',
        ...(explicit ? { publish: { isPublic: false, targets: [] } } : {}),
        steps: [
          {
            id: 'first',
            index: 1,
            type: 'manual',
            title: 'Keep private content',
          },
        ],
      }),
    )
    const result = await updateGuideSet(adapter, [guide.id], {
      kind: 'archive',
    })
    assert.equal(
      result.updated,
      1,
      'Private archive must pass the publication write guard',
    )
    const archived = await adapter.getGuide(guide.id)
    assert.equal(archived.status, 'archived')
    assert.deepEqual(archived.publish, guide.publish)
    const controller = new EditorController(adapter, archived)
    assert.equal(await controller.restoreVersion(1), 'restored')
    const restored = await adapter.getGuide(guide.id)
    assert.equal(restored.status, 'draft')
    assert.deepEqual(restored.publish, guide.publish)
    assert.equal(restored.steps[0]!.title, 'Keep private content')
    const raster = new Blob(
      [
        new Uint8Array(
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
            'base64',
          ),
        ),
      ],
      { type: 'image/png' },
    )
    const image = await adapter.putBlob(guide.id, {
      file: raster,
      kind: 'rendered',
      stepId: 'first',
    })
    restored.steps[0]!.screenshot = {
      original: null,
      rendered: image.key,
      width: 1,
      height: 1,
      devicePixelRatio: 1,
    }
    const withImage = await adapter.saveGuide(restored, restored.version)
    const copier = new EditorController(adapter, withImage)
    copier.edit((draft) => {
      duplicateStep(draft, 'first')
    })
    assert.equal(await copier.flush(), true)
    const copied = await adapter.getGuide(guide.id)
    assert.equal(copied.steps.length, 2)
    assert.deepEqual(copied.steps[1]!.screenshot, copied.steps[0]!.screenshot)
  }
  console.log(
    'Private-metadata smoke passed: actual PHP archive and content recovery preserve absent/explicit private publication state.',
  )
} finally {
  adapter.close()
  await fixture.close()
}
