"""Polygon area overlap, not bbox/convex-hull overlap, for direction ambiguity."""
from __future__ import annotations

import math

import pytest

from core.region_geometry import positive_area_overlap

L_SHAPE = [[0, 0], [1, 0], [1, .3], [.3, .3], [.3, 1], [0, 1]]


@pytest.mark.parametrize("first,second,expected", [
    ([[0, 0], [.4, 0], [.4, .4], [0, .4]], [[.6, .6], [1, .6], [1, 1], [.6, 1]], False),
    ([[0, 0], [.5, 0], [.5, 1], [0, 1]], [[.5, 0], [1, 0], [1, 1], [.5, 1]], False),
    ([[0, 0], [.5, 0], [.5, .5], [0, .5]], [[.5, .5], [1, .5], [1, 1], [.5, 1]], False),
    (L_SHAPE, [[.5, .5], [.9, .5], [.9, .9], [.5, .9]], False),
    (L_SHAPE, [[.3, .3], [.9, .3], [.9, .9], [.3, .9]], False),
    (L_SHAPE, [[.2, .2], [.5, .2], [.5, .5], [.2, .5]], True),
    (L_SHAPE, [[.1, .6], [.2, .6], [.2, .8], [.1, .8]], True),
    (L_SHAPE, L_SHAPE, True),
    ([[0, .3], [.3, .3], [.3, 0], [.6, 0], [.6, .3], [1, .3], [1, .6], [.6, .6], [.6, 1], [.3, 1], [.3, .6], [0, .6]],
     [[.1, .1], [.2, .1], [.2, .2], [.1, .2]], False),
    ([[0, .3], [.3, .3], [.3, 0], [.6, 0], [.6, .3], [1, .3], [1, .6], [.6, .6], [.6, 1], [.3, 1], [.3, .6], [0, .6]],
     [[.4, .4], [.5, .4], [.5, .5], [.4, .5]], True),
    ([[0, 0], [.1, 0], [.2, 0], [.5, 0], [1, 0], [1, 1], [.5, 1], [.2, 1], [0, 1]],
     [[.2, .2], [.8, .2], [.8, .8], [.2, .8]], True),
])
@pytest.mark.parametrize("reverse", [False, True])
def test_positive_area_intersection_handles_concavity_containment_contacts_and_winding(first, second, expected, reverse):
    left, right = (first[::-1], second[::-1]) if reverse else (first, second)
    assert positive_area_overlap(left, right) is expected
    assert positive_area_overlap(right, left) is expected


def test_many_vertices_and_tiny_valid_outline_keep_area_instead_of_becoming_a_bbox():
    circle = [[.5 + .001 * math.cos(i * 2 * math.pi / 150), .5 + .001 * math.sin(i * 2 * math.pi / 150)] for i in range(150)]
    assert positive_area_overlap(circle, circle[::-1])
    assert not positive_area_overlap(circle, [[.51, .51], [.52, .51], [.52, .52], [.51, .52]])


def test_invalid_or_self_intersecting_polygons_are_rejected_not_repaired():
    with pytest.raises(ValueError):
        positive_area_overlap([[0, 0], [1, 1], [0, 1], [1, 0]], L_SHAPE)
