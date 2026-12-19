#set page(width: 12cm, height: auto, margin: 1cm)
#import "@vienna/project:0.1.0": theorem, thm

= On equality

#include "intro.typ"

Reflexivity: $forall x. x = x$.

#text(font: "New Computer Modern")[Set in a font of its own.]

Set in a font of its own.

#theorem("chain")

So zero reaches two, by #thm("chain").

#theorem("many")
#theorem("many", layout: "list")
#theorem("many", layout: "inline")

#figure(image("figure.png", width: 3cm), caption: [A figure])

Data: #read("da" + "ta.txt")
