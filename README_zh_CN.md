<h1 align="center">Pretty Lattice</h1>

<p align="center">
  Pretty Lattice 是一个晶体结构可视化工具，用来快速做出美观、适合发表的结构图。
</p>
<p align="center">
  <a href="https://github.com/songfeitong/pretty-lattice/actions/workflows/ci.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/songfeitong/pretty-lattice/ci.yml?branch=main&label=CI&style=flat-square"></a>
  <a href="https://pypi.org/project/pretty-lattice/"><img alt="PyPI" src="https://img.shields.io/pypi/v/pretty-lattice?style=flat-square"></a>
  <img alt="Python 3.12+" src="https://img.shields.io/badge/python-3.12+-3776ab?style=flat-square">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square">
</p>


<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

- **美观**：内置更现代美观的颜色、材质、光照和景深效果
- **易用**：在浏览器里加载、预览和导出结构，直观易用的用户界面
- **可靠**：结构文件读取和分析基于成熟的 [pymatgen](https://github.com/materialsproject/pymatgen)
- **可扩展**：上万原子的结构也能流畅交互
- **灵活**：颜色、半径、材质、透明度、视角和导出参数都可以按需要修改

<p align="center">
  <img src="https://github.com/user-attachments/assets/2c70cb8e-d908-4455-9908-dc6009792177" alt="Pretty Lattice interface preview" width="90%">
</p>


## 为什么做 Pretty Lattice

我一直觉得想画出一张好看的晶体结构图很难。

传统的晶体学工具（比如 VESTA）功能确实强大，但默认的视觉效果总让人觉得过时。辣眼睛的配色、粗糙的3D效果，往往得花大量时间手动调整，画面才算勉强能看。当然，另一种选择是把结构导入像 Cinema 4D 或 Blender 这类专业 3D 软件里渲染，可那样又显得大炮打蚊子，而且学习曲线要陡峭得多。

Pretty Lattice 就是我为弥补二者之间的空白空缺所做的尝试。它基于 Three.js 构建，在相对轻量的同时保证高质量的画面。它提供了一个现代直观的用户界面，以及研究者熟悉的操作方式，开箱即用，直出干净又美观的晶体图。

> [!NOTE]
> 从设计的初衷开始，Pretty Lattice 就专注于**可视化**。它并不打算取代 VESTA、Materials Studio 这类成熟的材料分析工具，也不打算提供复杂的结构编辑或分析流程。打开的结构文件会被当作只读文件来处理。更推荐的工作方式是先用更专业的工具准备和分析结构，再把最终结构导入 Pretty Lattice 里查看、调整样式并导出图片。

## 安装

```shell
pip install pretty-lattice
```

也可以用 [uv](https://github.com/astral-sh/uv) 作为独立工具安装：

```shell
uv tool install pretty-lattice
```

运行环境：

- Python 3.12+
- macOS、Linux 或 Windows
- 任意现代浏览器

## 快速开始

安装后，启动本地图形界面：

```shell
prl
```

Pretty Lattice 会启动一个本地服务，并自动打开浏览器。

也可以不安装，临时运行：

```shell
uvx --from pretty-lattice prl
```

常用启动选项：

```shell
prl SrTiO3.cif                   # 直接带结构文件打开 GUI
prl SrTiO3.cif --spec fig.json   # 带结构和 FigureSpec 配方打开 GUI
prl --no-open                    # 只启动服务，不自动打开浏览器
prl -p 0                         # 自动选择可用端口
```

`prl gui` 是同一 GUI 启动器的显式子命令。

### 命令行与无头出图（适合脚本与 AI Agent）

Pretty Lattice 同时提供无头 CLI，底层 100% 复用与浏览器 GUI 相同的 Three.js 渲染与导出管线：

```shell
# 快速查看晶体信息（化学式、空间群、晶格参数、键族与多面体）
prl inspect SrTiO3.cif --json

# 无头渲染论文图（支持 PNG、JPG、PDF 或多组件 ZIP）
prl render SrTiO3.cif \
  --view 1,1,0 --material modern-matte \
  --polyhedra --legend --axes --combined \
  --bg white --width 2400 --fit \
  --write-spec fig.json -o fig.png

# 复用配方重新渲染，或查看完整 FigureSpec v1 JSON Schema
prl render SrTiO3.cif --spec fig.json -o fig.pdf
prl schema

# 单次 `prl render` 会自动复用后台热驻留 Worker（闲置 5 分钟自动退出）
prl worker status
prl worker stop
prl render --batch figures.json --json
```

### 可编程 Python 绘图引擎

用 `Scene` 读取晶体文件、ASE 对象或 NumPy 数组，用 `Volume` 渲染 VASP（`CHGCAR`、`LOCPOT`、`ELFCAR`）和 `.cube` 等值面与切片，用 `Legend` 一行开启微立体图例或导出透明单图标 swatch。定量配色可用 `shading="unlit"` 关闭光照，标签可用 `valign="middle"` 垂直居中。

```python
import pretty_lattice as pl

scene = pl.Scene.from_structure("SrTiO3.cif", repeat=(2, 2, 1), bonding="crystal-nn")
scene.atoms.where(element="Ti").set(radius=0.55)
scene.camera = pl.Camera.cartesian(outward=(1, 1, 1), up=(0, 0, 1))
scene.frame = pl.Frame.fixed(width_px=1600, height_px=1200, pixels_per_angstrom=80)
result = scene.render("SrTiO3.png", background="transparent", legend=True)
xy = result.project(scene.atoms.positions)
```

可直接运行的团簇和周期边示例见 [Python 快速上手](skills/pretty-lattice/references/python-scene.md)；如需让 AI Agent 直接驾驭整套工具链，可加载仓库自带的 [Pretty Lattice Agent Skill](skills/pretty-lattice/SKILL.md)（涵盖 CLI、Python 引擎、图例、体积场与动画）。通过 `result.warnings` 查看软件渲染回退和导出警告。

### 科研动画

用 `pip install "pretty-lattice[animation]"` 安装动画依赖，并准备一个基于 Chromium 的浏览器。下面几行代码会为整段 ASE 轨迹统一取景，输出 H.264 MP4。

```python
from ase.io import iread
import pretty_lattice as pl

movie = pl.animate(iread("md.traj"), "md.mp4", fps=30, size=(1920, 1080))
print(movie.frame_count, movie.duration, movie.warnings)
```

用 Python 生成器逐帧返回 `Scene`，可以控制配色、成键和标注，也可以[让切片穿过等值面](docs/animation.md#scan-a-scalar-field)，在三维视图旁同步显示同一张切片的正视图。[完整示例](examples/animation/README.md)包括苯晶体电子密度扫描、液态水氢键切换、锂离子迁移和双层 MoS₂ 环绕。

## 示例

### 材质预设

<p align="center">
  <img src="https://github.com/user-attachments/assets/9f7ce8f2-939f-4221-ac1c-087d7d5f2664" alt="SrTiO3 material preset examples" width="75%">
</p>

### 配色预设

<p align="center">
  <img src="https://github.com/user-attachments/assets/51f2d5de-b73a-466e-931c-cd0b50b98c32" alt="Ba2Ca2Cu3HgO8 color scheme examples" width="90%">
</p>

## 参与

本项目还在早期开发阶段，主要功能也还没有完全成型。

目前开发会先由维护者主导，暂时不接受 Pull Request。这样可以在核心体验还在打磨的时候，让项目方向保持清晰和集中。

欢迎 fork 这个项目，也欢迎通过 issue 提交 bug、建议或反馈。

## 许可证

Pretty Lattice 使用 [MIT License](LICENSE) 发布。
