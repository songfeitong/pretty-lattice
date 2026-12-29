import pytest


@pytest.fixture
def document():
    segment = dict(start=[0, 0, 0], end=[1, 0, 0], opacity=1)
    style = dict(color="#AbCdEf", opacity=1)
    return dict(
        version=1,
        camera=dict(outward=[0, 0, 1], up=[0, 1, 0], target=[0, 0, 0]),
        frame=dict(mode="fit", widthPx=250, heightPx=200, paddingPx=10),
        background="#FFFFFF",
        material="modern-matte",
        lighting=dict(intensityScale=1),
        fog=None,
        spheres=[dict(center=[0, 0, 0], radius=1, **style)],
        cylinders=[dict(**segment, radius=1, startColor="#000000", endColor="#ffffff")],
        arrows=[dict(**segment, shaftRadius=0.1, headRadius=0.2, headLength=0.3, color="#ffffff")],
        meshes=[
            dict(
                vertices=[[0, 0, 0], [1, 0, 0], [0, 1, 0]],
                triangles=[[0, 1, 2]],
                depthMode="shell",
                edges=None,
                **style,
            )
        ],
        lines=[dict(**segment, color="#123abc", widthPx=1, dash=None)],
        labels=[
            dict(anchor=[0, 0, 0], text="A", offsetPx=[1, 2], fontSizePx=12, align="left", **style)
        ],
        export=dict(format="png", supersampling=2, meshQuality="high"),
    )


@pytest.fixture
def projection():
    return dict(
        widthPx=250,
        heightPx=200,
        pixelsPerAngstrom=10,
        right=[1, 0, 0],
        up=[0, 1, 0],
        outward=[0, 0, 1],
        target=[0, 0, 0],
        centerOffsetAngstrom=[0, 0],
        pixelConvention="canvas-edge",
    )
