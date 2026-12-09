import { parentPort } from 'node:worker_threads'
import { runJob } from '@kharos/sim/worker'

parentPort!.on('message', runJob)
