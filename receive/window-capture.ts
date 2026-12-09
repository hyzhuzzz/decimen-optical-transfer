export async function acquireWindow(
  media: Pick<MediaDevices, "getDisplayMedia">,
  fps: number,
): Promise<MediaStream> {
  const stream = await media.getDisplayMedia({
    audio: false,
    video: { displaySurface: "window", frameRate: { ideal: fps } },
  });
  const track = stream.getVideoTracks()[0];
  const surface = track?.getSettings().displaySurface;
  if (!track || (surface && surface !== "window")) {
    stream.getTracks().forEach((track) => track.stop());
    throw new DOMException("Select an application window", "WindowSelectionRequired");
  }
  return stream;
}
