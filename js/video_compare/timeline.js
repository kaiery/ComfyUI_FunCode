// Source times are seconds relative to the first displayed frame. Endpoints are exclusive.
export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export function frameTime(info, number) {
    if (number >= info.frames) return info.duration;
    if (number <= 0) return 0;
    const i = Math.floor(number);
    const from = info.times?.[i] ?? i * info.interval;
    const to = i + 1 === info.frames ? info.duration : info.times?.[i + 1] ?? (i + 1) * info.interval;
    return from + (to - from) * (number - i);
}

function position(info, time) {
    if (time >= info.duration) return info.frames;
    if (time <= 0) return 0;
    let i;
    if (info.times) {
        let lo = 0, hi = info.frames;
        while (lo + 1 < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (info.times[mid] <= time) lo = mid;
            else hi = mid;
        }
        i = lo;
    } else {
        i = Math.min(info.frames - 1, Math.floor(time / info.interval));
    }
    const start = frameTime(info, i);
    return i + (time - start) / (frameTime(info, i + 1) - start);
}

export function frameAt(info, time) {
    return clamp(Math.floor(position(info, time) + 1e-7), 0, info.frames - 1);
}

export function timeline(a, b, sync, offset) {
    const master = a || b;
    if (!master) return null;
    const pair = !!(a && b);
    const locked = pair && sync === "frame";
    const coordinate = locked ? a : b;
    const start = pair ? frameTime(coordinate, -offset) : 0;
    const end = pair ? Math.min(a.duration, frameTime(coordinate, b.frames - offset)) : master.duration;
    const last = Math.max(start, end - 1e-6);
    return {
        master, pair, start, end, last,
        valid: start < end,
        time(side, time) {
            if (!pair || side === "a" || (!locked && !offset)) return time;
            return frameTime(b, position(coordinate, time) + offset);
        },
        // The audible video supplies the clock, even when the timeline uses A's frame numbers.
        toTimeline(side, mediaTime) {
            if (!pair || side === "a" || (!locked && !offset)) return mediaTime;
            return frameTime(coordinate, position(b, mediaTime) - offset);
        },
        rate(side) {
            return locked && side === "b" ? a.fps / b.fps : 1;
        },
        jump(number) {
            return clamp(frameTime(master, number), start, last);
        },
    };
}

export function clock(seconds) {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const pad = value => String(value).padStart(2, "0");
    return pad(Math.floor(ms / 60000)) + ":" + pad(Math.floor(ms / 1000) % 60)
        + "." + String(ms % 1000).padStart(3, "0");
}
