"""Exact file/geometry binding for video scenes before any model request."""
from __future__ import annotations

import hashlib
from pathlib import Path

from .media import media_video


def media_video_bound(inputs, params, services, node_id):
    path = Path(inputs['media'])
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != params['sha256']:
        raise ValueError('视频与标注场景的原文件不一致。')
    video = media_video(inputs, {}, services, node_id)
    if video.size != (params['width'], params['height']):
        raise ValueError('视频尺寸与标注来源不一致。')
    return video
