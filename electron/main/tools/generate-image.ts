import type { ReferenceImage } from '../../../shared/tools/generate-image.js'
import { messageOf } from '../../../shared/core/guards.js'
import { generateImageParameters } from '../../../shared/tools/generate-image-params.js'
import { generateImageName } from '../../../shared/tools/generate-image.js'
import { readReferenceImages } from '../image-draw.js'
import { defineTool } from './define.js'

/**
 * The picture itself is the result: it reaches the reply as a tool image, so the user sees it where
 * the call sits and the next turn reads it as a block, like any other picture the model was given.
 */
export const generateImageModule = defineTool({
  name: generateImageName,
  label: 'Generate image',
  group: 'chat',
  defaultMode: 'lazy',
  description: [
    'Ask the configured image model for a picture. Use it when the user asks for an illustration, a mockup, an icon, or an edit of an existing image.',
    'Describe the subject, the style and the composition in `prompt`. Pass local file paths in `images` to edit or guide the output with reference pictures.',
  ].join(' '),
  guideline:
    'When the user asks for a picture, load `generate_image` and let it draw; never pretend to have made one.',
  schema: generateImageParameters,
  execute: async (params, host, { signal }) => {
    if (!host.generateImage) {
      return {
        content: [
          { type: 'text', text: 'Image generation is not available in this conversation.' },
        ],
        details: {},
        isError: true,
      }
    }

    let images: ReferenceImage[] = []

    if (params.images?.length) {
      try {
        images = await readReferenceImages(params.images, host.resolvePath)
      } catch (error) {
        return {
          content: [{ type: 'text', text: messageOf(error) }],
          details: {},
          isError: true,
        }
      }
    }

    const result = await host.generateImage(params.prompt, {
      ...(images.length > 0 ? { images } : {}),
      ...(params.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
      ...(params.size ? { size: params.size } : {}),
      signal,
    })

    // A picture is the result: words beside it explain a refusal, they do not stand for one
    if (result.images.length === 0) {
      return {
        content: [{ type: 'text', text: result.text || 'The image model returned no picture.' }],
        details: {},
        isError: true,
      }
    }

    return {
      content: [
        {
          type: 'text',
          text:
            result.text ||
            `Generated ${result.images.length} image${result.images.length > 1 ? 's' : ''}.`,
        },
        ...result.images.map((image) => ({
          type: 'image' as const,
          data: image.data,
          mimeType: image.mimeType,
        })),
      ],
      details: {},
    }
  },
})
