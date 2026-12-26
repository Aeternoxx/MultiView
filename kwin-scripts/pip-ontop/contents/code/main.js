function isPip(w) {
    var cap = w.caption || "";
    return /picture[- ]?in[- ]?picture/i.test(cap) || (w.width < 1000 && w.height < 700);
}

function apply(w) {
    if (isPip(w)) {
        w.keepAbove = true;
    }
}

workspace.windowAdded.connect(apply);
workspace.windowList().forEach(apply);