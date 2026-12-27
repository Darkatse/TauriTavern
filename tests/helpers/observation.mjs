// Intersection observers of one document report together.
export async function nextObservation() {
    await new Promise(resolve => {
        const probe = new IntersectionObserver(() => {
            probe.disconnect();
            resolve();
        });
        probe.observe(document.body);
    });
    await new Promise(resolve => setTimeout(resolve, 0));
}
