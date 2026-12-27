import { installedPiImages } from './pi-images.js'
import { serveImages } from './thread.js'

serveImages(installedPiImages({ kind: 'thread' }))
