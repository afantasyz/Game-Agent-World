// AudioWorklet already receives the Web Audio context's mono 16 kHz mix.
// Its output stays silent: the microphone must never feed back to the player.
class StarMicrophone extends AudioWorkletProcessor {
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (mono?.length) this.port.postMessage(mono)
    return true
  }
}
registerProcessor('star-microphone', StarMicrophone)
