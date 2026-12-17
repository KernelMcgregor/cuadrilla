export function App() {
  return (
    <main>
      <h1>my-app</h1>
      <SaveButton />
    </main>
  );
}

function SaveButton() {
  return (
    <button
      id="save"
      style={{ position: "absolute", left: 40, top: 120, width: 120, height: 40 }}
    >
      Save
    </button>
  );
}
