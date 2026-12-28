if (window.location.pathname === "/render") {
  void import("./render/bootstrap").then(({ runRenderJob }) => runRenderJob());
} else {
  void import("./app/bootstrap").then(({ mountApp }) => mountApp());
}
