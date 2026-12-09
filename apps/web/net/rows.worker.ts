import { runJob } from '@kharos/sim/worker'

self.onmessage = ({ data }) => runJob(data)
self.postMessage('ready')
