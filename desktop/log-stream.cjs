// A GUI process can outlive the terminal or test runner that launched it.
module.exports = function guardLogStream(stream) {
  if (!stream) return
  stream.on('error', function onError(error) {
    if (error.code === 'EPIPE') return
    if (stream.listenerCount('error') === 1) throw error
  })
}
